import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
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
 * FEAT-SHP-06 D4/D7: each cancel step is one READ COMMITTED transaction on one connection whose
 * first shipment statement is the row lock; everything after it reads data committed before the
 * lock was granted, and nothing is read on a second (root) connection while it is open.
 */

const RC = { isolationLevel: 'ReadCommitted' };

function code(error: unknown) {
  const response = (error as { getResponse?(): { error: { code: string } } }).getResponse?.();
  return response?.error.code;
}

function answers(extra: Answers): Answers {
  return {
    'user.findFirst': () => ({ store_scopes: ['*'], warehouse_scopes: ['*'] }),
    'warehouse.findMany': () => [{ id: 'w-1', code: 'W1' }],
    'carrierAccount.findFirst': () => ({ environment: 'sandbox' }),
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
  assert.deepEqual(options, [RC]);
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
  // Planning and recording are READ COMMITTED; the response view is a plain read.
  assert.deepEqual(options, [RC, RC, undefined]);
  // Lock order: shipment row, then the shop rows, then the scope reads.
  assert.ok(log.indexOf('lock') < log.indexOf('shopLock'));
  assert.ok(log.indexOf('shopLock') < log.indexOf('user.findFirst'));
  assert.ok(log.lastIndexOf('lock') < log.indexOf('shipmentCancelRequest.updateMany'));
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
  assert.deepEqual(options, [RC]);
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
  assert.deepEqual(options, [RC]);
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
  assert.deepEqual(options, [RC, RC]);
});
