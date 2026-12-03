import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import { CANCEL_PERMISSION } from './cancel-input';
import { ShipmentCancelService } from './shipment-cancel.service';

/** FEAT-SHP-06 D4/D6: one carrier call in flight per request, one cancel step per shipment. */

const M = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const R = '33333333-3333-4333-8333-333333333333';
const actor = { merchantId: M, userId: 'u1', role: 'OWNER' } as never;
const body = { confirm: true, reason_code: 'OTHER' };
const key = 'k'.repeat(16);
const flush = () => new Promise((resolve) => setImmediate(resolve));

type Answers = Record<string, (args: never) => unknown>;

/** A transaction client that logs `model.method` calls and answers from `answers`. */
function fakeDb(log: string[], answers: Answers) {
  const call = (name: string) => async (args: never) => {
    log.push(name);
    const answer = answers[name];
    return answer ? answer(args) : null;
  };
  const tx = new Proxy(
    {},
    {
      get: (_, model: string) =>
        model === '$queryRaw'
          ? call('lock')
          : new Proxy({}, { get: (__, method: string) => call(`${model}.${method}`) }),
    }
  );
  const run = (fn: (t: unknown) => unknown) => fn(tx);
  return { extended: { $transaction: run }, $transaction: run };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function service(db: unknown, gateway: object) {
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { merchantId: M, userId: 'u1', role: 'OWNER' },
      permSet: new Set([CANCEL_PERMISSION]),
    }),
  };
  const registry = { check: async () => ({ allowed: true }) };
  return new ShipmentCancelService(
    db as never,
    rbac as never,
    registry as never,
    {
      supportsCancel: () => true,
      supportsLookup: () => true,
      lookup: async () => ({ kind: 'ACTIVE' }),
      ...gateway,
    } as never
  );
}

const request = {
  id: R,
  merchant_id: M,
  shipment_id: S,
  reason_code: 'OTHER',
  status: 'PENDING',
  attempt: 1,
  created_at: new Date(),
  updated_at: new Date(),
};
const plan = {
  kind: 'SEND',
  id: R,
  request,
  target: Object.freeze({ merchant_id: M, carrier_code: 'GHN', environment: 'sandbox' }),
};

/** Records the statuses written to the request row (`from→to`) and answers its current view. */
function recorder(log: string[], row = { ...request }) {
  const answers: Answers = {
    lock: () => [{ current_status: 'PICKING' }],
    'shipmentCancelRequest.updateMany': ((args: {
      where: { status: string | { in: string[] }; attempt?: number };
      data: { status: string };
    }) => {
      const { status, attempt } = args.where;
      const matches =
        typeof status === 'string' ? status === row.status : status.in.includes(row.status);
      if (!matches || (attempt !== undefined && attempt !== row.attempt)) return { count: 0 };
      log.push(`${row.status}->${args.data.status}`);
      row.status = args.data.status;
      return { count: 1 };
    }) as never,
    'shipment.updateMany': () => (log.push('shipment->CANCELLED'), { count: 1 }),
    'shipmentCancelRequest.findFirstOrThrow': () => ({
      ...row,
      failure_code: null,
      shipment: { current_status: row.status === 'CANCELLED' ? 'CANCELLED' : 'PICKING' },
    }),
  };
  return answers;
}

test('D6: past the 20 s wait the call stays in flight and its late result is recorded', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const log: string[] = [];
  const writes: string[] = [];
  const carrier = deferred<unknown>();
  let sent = 0;
  const svc = service(fakeDb(log, recorder(writes)), {
    cancel: () => (sent++, carrier.promise),
  });
  (svc as unknown as { begin: () => unknown }).begin = async () => plan;
  const answered = svc.cancel(actor, S, body, key, R);
  await flush();
  t.mock.timers.tick(20_000);
  const first = await answered;
  // Still PENDING: nothing written as unknown, so a same-key retry now is CANCEL_IN_PROGRESS.
  assert.equal(first.data.status, 'PENDING');
  assert.deepEqual(writes, []);
  carrier.resolve({ kind: 'SUCCEEDED' });
  for (let i = 0; i < 5; i++) await flush();
  assert.deepEqual(writes, ['PENDING->CANCELLED', 'shipment->CANCELLED']);
  assert.equal(sent, 1);
});

test('D6: at the call limit the call is aborted; a later confirmation is still applied', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes: string[] = [];
  const carrier = deferred<unknown>();
  let signal: AbortSignal | undefined;
  const svc = service(fakeDb([], recorder(writes)), {
    cancel: (_: unknown, s: AbortSignal) => ((signal = s), carrier.promise),
  });
  (svc as unknown as { begin: () => unknown }).begin = async () => plan;
  const answered = svc.cancel(actor, S, body, key, R);
  await flush();
  t.mock.timers.tick(20_000);
  await answered;
  await flush();
  t.mock.timers.tick(10_000);
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(signal?.aborted, true);
  assert.deepEqual(writes, ['PENDING->OUTCOME_UNKNOWN']);
  carrier.resolve({ kind: 'SUCCEEDED' });
  for (let i = 0; i < 5; i++) await flush();
  assert.deepEqual(writes, [
    'PENDING->OUTCOME_UNKNOWN',
    'OUTCOME_UNKNOWN->CANCELLED',
    'shipment->CANCELLED',
  ]);
});

test('D6: a late confirmation reaches the shipment even after a retry claimed the request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes: string[] = [];
  const row = { ...request };
  const carrier = deferred<unknown>();
  const svc = service(fakeDb([], recorder(writes, row)), { cancel: () => carrier.promise });
  (svc as unknown as { begin: () => unknown }).begin = async () => plan;
  const answered = svc.cancel(actor, S, body, key, R);
  await flush();
  t.mock.timers.tick(20_000);
  await answered;
  await flush();
  t.mock.timers.tick(10_000);
  for (let i = 0; i < 5; i++) await flush();
  // A same-key retry claimed the unknown row for attempt 2 (its reconciliation is in flight).
  Object.assign(row, { status: 'PENDING', attempt: 2 });
  carrier.resolve({ kind: 'SUCCEEDED' });
  for (let i = 0; i < 5; i++) await flush();
  assert.deepEqual(writes, [
    'PENDING->OUTCOME_UNKNOWN',
    'PENDING->CANCELLED',
    'shipment->CANCELLED',
  ]);
});

test('D6: reconciling an unknown outcome never resends the cancel on a live carrier state', async () => {
  const writes: string[] = [];
  const row = { ...request, status: 'PENDING', attempt: 2 };
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  const lookup = mock.fn(async () => ({ kind: 'ACTIVE' }));
  const svc = service(fakeDb([], recorder(writes, row)), { cancel, lookup });
  const reconcile = { ...plan, kind: 'RECONCILE', request: row };
  (svc as unknown as { begin: () => unknown }).begin = async () => reconcile;
  const answered = await svc.cancel(actor, S, body, key, R);
  // ACTIVE now does not prove the first cancel failed (CARRIER-ADAPTER): it stays unknown.
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(cancel.mock.callCount(), 0);
  assert.deepEqual(writes, ['PENDING->OUTCOME_UNKNOWN']);
  assert.equal(answered.data.status, 'OUTCOME_UNKNOWN');
  assert.equal(answered.data.next_action, 'RETRY_SAME_KEY');
});

test('D6: a same-key retry while the first call is in flight sends nothing', async () => {
  const log: string[] = [];
  const svc = service(fakeDb(log, { lock: () => [{ current_status: 'PICKING' }] }), {});
  const prior = { ...request, request_hash: 'h', updated_at: new Date(Date.now() - 41_000) };
  const replay = (svc as unknown as { replay: (...a: unknown[]) => Promise<unknown> }).replay;
  await assert.rejects(replay.call(svc, {}, actor, { id: S }, prior, 'h', R), (error: never) => {
    const response = (error as { getResponse(): { error: { code: string } } }).getResponse();
    return response.error.code === 'CANCEL_IN_PROGRESS';
  });
  assert.deepEqual(log, []);
});

test('D4: a cancel confirmed by another key meanwhile is seen under the shipment lock', async () => {
  const log: string[] = [];
  let locks = 0;
  const shipment = {
    id: S,
    merchant_id: M,
    branch_id: null,
    warehouse_id: 'W1',
    carrier_code: 'GHN',
    carrier_account_id: M,
    tracking_code: 'T1',
    current_status: 'PICKING',
  };
  const db = fakeDb(log, {
    'user.findFirst': () => ({ store_scopes: ['*'], warehouse_scopes: ['*'] }),
    'shipment.findFirst': () => shipment,
    'warehouse.findMany': () => [{ id: 'w-1', code: 'W1' }],
    // Request A committed CANCELLED after this snapshot: PostgreSQL fails the lock with 40001,
    // and the fresh snapshot then holds the cancelled shipment.
    lock: () => {
      if (++locks === 1)
        throw Object.assign(new Error('could not serialize access'), { code: '40001' });
      shipment.current_status = 'CANCELLED';
      return [{ current_status: 'CANCELLED' }];
    },
    'carrierAccount.findFirst': () => ({ environment: 'sandbox' }),
    'shipmentCancelRequest.create': ((args: { data: object }) => ({
      ...request,
      ...args.data,
    })) as never,
  });
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  const svc = service(db, { cancel });
  await assert.rejects(svc.cancel(actor, S, body, key, R), (error: never) => {
    const response = (error as { getResponse(): { error: { code: string } } }).getResponse();
    return response.error.code === 'SHIPMENT_ALREADY_CANCELLED';
  });
  assert.equal(cancel.mock.callCount(), 0);
  assert.ok(!log.includes('shipmentCancelRequest.create'));
  // The lock precedes the request reads of every attempt.
  assert.ok(log.indexOf('lock') < log.indexOf('shipmentCancelRequest.findFirst'));
});
