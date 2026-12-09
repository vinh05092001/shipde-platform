import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import { CANCEL_PERMISSION } from './cancel-input';
import {
  M,
  R,
  S,
  actor,
  body,
  fakeDb,
  key,
  request,
  service,
  shipmentRow,
  type Answers,
} from './shipment-cancel.unit-support';

/**
 * FEAT-SHP-06 D2/D4/D7: the scope is decided first in its own repeatable-read transaction (the
 * repo-wide `inScopeSnapshot` rule); then each cancel step is one READ COMMITTED transaction on one
 * connection whose first shipment statement is the row lock; everything after it reads data
 * committed before the lock was granted, and nothing is read on a second (root) connection while a
 * transaction is open.
 */

const RR = { isolationLevel: 'RepeatableRead' };
const RC = { isolationLevel: 'ReadCommitted' };

function code(error: unknown) {
  const response = (error as { getResponse?(): { error: { code: string } } }).getResponse?.();
  return response?.error.code;
}

function answers(extra: Answers): Answers {
  return {
    'user.findFirst': () => ({ store_scopes: ['*'], warehouse_scopes: ['*'] }),
    'warehouse.findMany': () => [{ id: 'w-1', code: 'W1' }],
    'shipment.findFirst': () => ({ id: S, branch_id: null, warehouse_id: 'W1' }),
    'carrierAccount.findFirst': () => ({ environment: 'sandbox', permission_profile: 'ACTION' }),
    'shipmentCancelRequest.create': ((args: { data: object }) => ({
      ...request,
      ...args.data,
    })) as never,
    ...extra,
  };
}

test('D7/AC-SHP-06-05: a pickup committed after the transaction began but before the lock blocks the cancel', async () => {
  const log: string[] = [];
  const options: unknown[] = [];
  const inTransit = {
    normalized_status: 'IN_TRANSIT',
    occurred_at: new Date(),
    received_at: new Date(),
  };
  // Ordering: the transaction is open (actor locked); the poller commits IN_TRANSIT without
  // touching the shipment row (stored status stays PICKING); the cancel's row lock is granted
  // after that commit. Every statement after the lock sees the event.
  let committed = false;
  let eventWhere: unknown;
  const db = fakeDb(
    log,
    answers({
      lock: () => ((committed = true), [shipmentRow()]),
      'shipmentEvent.findFirst': ((args: { where: unknown }) => (
        (eventWhere = args.where), committed ? inTransit : null
      )) as never,
    }),
    options
  );
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  await assert.rejects(
    service(db, { cancel }).cancel(actor, S, body, key, R),
    (error: unknown) => code(error) === 'SHIPMENT_NOT_CANCELLABLE'
  );
  assert.equal(cancel.mock.callCount(), 0);
  assert.ok(!log.includes('shipmentCancelRequest.create'));
  assert.ok(log.indexOf('lock') < log.indexOf('shipmentEvent.findFirst'));
  assert.deepEqual(eventWhere, { shipment_id: S, shipment: { merchant_id: M } });
  assert.deepEqual(options, [RR, RC]);
});

test('D4/D7: no root-client query is made while a cancel transaction holds its connection', async () => {
  const log: string[] = [];
  const options: unknown[] = [];
  const row = { ...request };
  const db = fakeDb(
    log,
    answers({
      lock: () => [shipmentRow()],
      'shipmentCancelRequest.updateMany': () => ((row.status = 'CANCELLED'), { count: 1 }),
      'shipment.updateMany': () => ({ count: 1 }),
      // FEAT-LBL-03: the confirmed outcome voids the label in the same transaction.
      'shipmentLabelVoid.createManyAndReturn': () => [{ id: 'void-1' }],
      'shipmentCancelRequest.findFirstOrThrow': () => ({
        ...row,
        failure_code: null,
        shipment: { current_status: row.status === 'CANCELLED' ? 'CANCELLED' : 'PICKING' },
      }),
    }),
    options
  );
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  const answered = await service(db, { cancel }).cancel(actor, S, body, key, R);
  assert.equal(answered.data.status, 'CANCELLED');
  assert.equal(cancel.mock.callCount(), 1);
  assert.deepEqual(
    log.filter((entry) => entry.startsWith('db.') || entry.startsWith('ROOT_IN_TX:')),
    []
  );
  // Scope snapshot, then planning and recording READ COMMITTED; the response view a plain read.
  assert.deepEqual(options, [RR, RC, RC, undefined]);
  // The scope is read before the shipment lock; no shop row is locked.
  assert.ok(log.indexOf('user.findFirst') < log.indexOf('lock'));
  assert.ok(!log.includes('shopLock'));
  assert.ok(log.lastIndexOf('lock') < log.indexOf('shipmentCancelRequest.updateMany'));
  // FEAT-LBL-03 D4: the label void is written on the transaction client, after the shipment move.
  assert.ok(
    log.indexOf('shipment.updateMany') < log.indexOf('shipmentLabelVoid.createManyAndReturn')
  );
});

test('D4: another key whose request committed while this one waited on the lock is CANCEL_IN_PROGRESS', async () => {
  const log: string[] = [];
  const options: unknown[] = [];
  // Request A holds the row lock and commits its PENDING claim; B's lock is granted afterwards.
  let committedA = false;
  const db = fakeDb(
    log,
    answers({
      lock: () => ((committedA = true), [shipmentRow()]),
      'shipmentCancelRequest.findFirst': ((args: { where: { idempotency_key?: string } }) =>
        args.where.idempotency_key === undefined && committedA ? { id: R } : null) as never,
    }),
    options
  );
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  await assert.rejects(
    service(db, { cancel }).cancel(actor, S, body, 'b'.repeat(16), R),
    (error: unknown) => code(error) === 'CANCEL_IN_PROGRESS'
  );
  assert.equal(cancel.mock.callCount(), 0);
  assert.ok(!log.includes('shipmentCancelRequest.create'));
  assert.ok(log.indexOf('lock') < log.indexOf('shipmentCancelRequest.findFirst'));
  // Decided in the first run: no serialization failure and no re-run are relied on.
  assert.deepEqual(options, [RR, RC]);
});

test('AC-CAR-13-10: a new key cannot resend a cancel handed off after an unsupported lookup', async () => {
  const log: string[] = [];
  const db = fakeDb(
    log,
    answers({
      lock: () => [{ ...shipmentRow(), carrier_code: 'JT' }],
      'shipmentCancelRequest.findFirst': ({
        where,
      }: {
        where: { idempotency_key?: string; OR?: object[] };
      }) => {
        if (where.idempotency_key) return null;
        assert.deepEqual(where.OR, [
          { status: { in: ['PENDING', 'OUTCOME_UNKNOWN'] } },
          { status: 'MANUAL_REQUIRED', attempt: { gt: 1 } },
        ]);
        return { id: R };
      },
    })
  );
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  await assert.rejects(
    service(db, { cancel }).cancel(actor, S, body, key, R),
    (error: unknown) => code(error) === 'CANCEL_IN_PROGRESS'
  );
  assert.equal(cancel.mock.callCount(), 0);
  assert.ok(!log.includes('shipmentCancelRequest.create'));
});

test('D4: another key whose cancel was confirmed while this one waited on the lock is refused', async () => {
  const log: string[] = [];
  const options: unknown[] = [];
  const db = fakeDb(
    log,
    answers({ lock: () => [{ ...shipmentRow(), current_status: 'CANCELLED' }] }),
    options
  );
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  await assert.rejects(
    service(db, { cancel }).cancel(actor, S, body, 'b'.repeat(16), R),
    (error: unknown) => code(error) === 'SHIPMENT_ALREADY_CANCELLED'
  );
  assert.equal(cancel.mock.callCount(), 0);
  assert.ok(!log.includes('shipmentCancelRequest.create'));
  assert.deepEqual(options, [RR, RC]);
});

test('D4: a deadlock rolls the step back and runs it again in a new transaction', async () => {
  const log: string[] = [];
  const options: unknown[] = [];
  let locks = 0;
  const db = fakeDb(
    log,
    answers({
      lock: () => {
        if (++locks === 1) throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
        return [{ ...shipmentRow(), current_status: 'CANCELLED' }];
      },
    }),
    options
  );
  await assert.rejects(
    service(db, {}).cancel(actor, S, body, key, R),
    (error: unknown) => code(error) === 'SHIPMENT_ALREADY_CANCELLED'
  );
  assert.equal(locks, 2);
  assert.deepEqual(options, [RR, RC, RC]);
});

/**
 * Runs one cancel as a scoped (non-Owner) actor, splitting the log by transaction and recording
 * whether a transaction was opened while another was still open.
 */
async function byTransaction(extra: Answers, gateway: object = {}) {
  const log: string[] = [];
  const options: unknown[] = [];
  const db = fakeDb(log, answers(extra), options) as unknown as {
    extended: { $transaction: (fn: unknown, opts?: unknown) => Promise<unknown> };
  };
  const inner = db.extended.$transaction;
  const runs: string[][] = [];
  let open = 0;
  let nested = false;
  db.extended.$transaction = async (fn, opts) => {
    if (open > 0) nested = true;
    open++;
    const from = log.length;
    try {
      return await inner(fn, opts);
    } finally {
      open--;
      runs.push(log.slice(from));
    }
  };
  const svc = service(db, gateway);
  Object.assign(svc, {
    rbac: {
      lockAndAuthorizeActor: async () => ({
        actorSnapshot: { merchantId: M, userId: 'u1', role: 'STAFF' },
        permSet: new Set([CANCEL_PERMISSION]),
      }),
    },
  });
  const outcome = await svc.cancel(actor, S, body, key, R).catch((error: unknown) => error);
  return { runs, options, nested, log, outcome };
}

test('D2/D4: the scope is decided in its own repeatable-read transaction before planning opens', async () => {
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  const { runs, options, nested, log } = await byTransaction(
    {
      lock: () => [shipmentRow()],
      'user.findFirst': () => ({ store_scopes: [], warehouse_scopes: ['W1'] }),
    },
    { cancel }
  );
  assert.equal(nested, false);
  assert.deepEqual(options.slice(0, 2), [RR, RC]);
  const [scope, planning] = runs;
  // Step 1: actor, grants and the shipment's stored origin in one snapshot; no row lock taken.
  assert.ok(scope.includes('user.findFirst'));
  assert.ok(scope.includes('warehouse.findMany'));
  assert.ok(scope.includes('shipment.findFirst'));
  assert.ok(!scope.includes('lock') && !scope.includes('shopLock'));
  // Step 2: the shipment lock first; no scope re-read by code and no shop-row lock.
  assert.equal(
    planning.find((entry) => entry !== 'lock'),
    'shipmentCancelRequest.findFirst'
  );
  assert.equal(planning[0], 'lock');
  for (const entry of ['user.findFirst', 'warehouse.findMany', 'branch.findMany', 'shopLock'])
    assert.ok(!planning.includes(entry), entry);
  assert.ok(!log.includes('shopLock'));
  assert.ok(!log.some((entry) => entry.startsWith('ROOT_IN_TX:')));
  assert.equal(cancel.mock.callCount(), 1);
});

test('D2: a warehouse grant that resolves to another row than the stored origin is 404 before planning', async () => {
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  const { runs, options, outcome } = await byTransaction(
    {
      'user.findFirst': () => ({ store_scopes: ['*'], warehouse_scopes: ['W1'] }),
      'warehouse.findMany': ((args: { where: { OR: { code?: { in: string[] } }[] } }) => {
        const codes = args.where.OR.flatMap((clause) => clause.code?.in ?? []);
        return codes.includes('W2') ? [{ id: 'w-2', code: 'W2' }] : [{ id: 'w-1', code: 'W1' }];
      }) as never,
      'shipment.findFirst': () => ({ id: S, branch_id: null, warehouse_id: 'W2' }),
    },
    { cancel }
  );
  assert.equal(code(outcome), 'RESOURCE_NOT_FOUND');
  assert.deepEqual(options, [RR]);
  assert.equal(runs.length, 1);
  assert.equal(cancel.mock.callCount(), 0);
});
