import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import { requestHash } from './cancel-input';
import {
  M,
  R,
  S,
  actor,
  body,
  deferred,
  fakeDb,
  flush,
  key,
  plan,
  recorder,
  request,
  service,
} from './shipment-cancel.unit-support';

/** FEAT-SHP-06 D4/D6: one carrier call in flight per request, one cancel step per shipment. */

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

test('D6: a failed OUTCOME_UNKNOWN write at the limit does not drop a later confirmation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes: string[] = [];
  const answers = recorder(writes);
  const claim = answers['shipmentCancelRequest.updateMany'];
  let failed = 0;
  answers['shipmentCancelRequest.updateMany'] = ((args: { data: { status: string } }) => {
    if (args.data.status === 'OUTCOME_UNKNOWN' && failed++ === 0)
      throw new Error('connection lost');
    return claim(args as never);
  }) as never;
  const carrier = deferred<unknown>();
  const svc = service(fakeDb([], answers), { cancel: () => carrier.promise });
  (svc as unknown as { begin: () => unknown }).begin = async () => plan;
  const answered = svc.cancel(actor, S, body, key, R);
  await flush();
  t.mock.timers.tick(20_000);
  await answered;
  await flush();
  t.mock.timers.tick(10_000);
  for (let i = 0; i < 5; i++) await flush();
  assert.equal(failed, 1);
  assert.deepEqual(writes, []);
  carrier.resolve({ kind: 'SUCCEEDED' });
  for (let i = 0; i < 5; i++) await flush();
  assert.deepEqual(writes, ['PENDING->CANCELLED', 'shipment->CANCELLED']);
});

test('AC-SHP-06-04: a same-key retry past the attempt cap still reads the carrier and records the cancel', async () => {
  const writes: string[] = [];
  const log: string[] = [];
  const row = {
    ...request,
    status: 'OUTCOME_UNKNOWN',
    attempt: 1000,
    idempotency_key: key,
    request_hash: requestHash(S, { reason_code: 'OTHER' } as never),
  };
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
  const answers = recorder(writes, row);
  const claim = answers['shipmentCancelRequest.updateMany'];
  const attempts: number[] = [];
  Object.assign(answers, {
    'user.findFirst': () => ({ store_scopes: ['*'], warehouse_scopes: ['*'] }),
    'shipment.findFirst': () => shipment,
    'warehouse.findMany': () => [{ id: 'w-1', code: 'W1' }],
    'carrierAccount.findFirst': () => ({ environment: 'sandbox' }),
    'shipmentCancelRequest.findFirst': () => ({ ...row }),
    'shipmentCancelRequest.updateMany': ((args: { data: { attempt?: number } }) => {
      if (args.data.attempt !== undefined) attempts.push(args.data.attempt);
      return claim(args as never);
    }) as never,
  });
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  const lookup = mock.fn(async () => ({ kind: 'CANCELLED' }));
  const svc = service(fakeDb(log, answers), { cancel, lookup });
  const answered = await svc.cancel(actor, S, body, key, R);
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(cancel.mock.callCount(), 0);
  // The attempt stays at the migration's CHECK bound instead of passing it.
  assert.deepEqual(attempts, [1000]);
  assert.deepEqual(writes, [
    'OUTCOME_UNKNOWN->PENDING',
    'PENDING->CANCELLED',
    'shipment->CANCELLED',
  ]);
  assert.equal(answered.data.status, 'CANCELLED');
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

test('D7/AC-SHP-06-05: a pickup committed after the snapshot but before the lock blocks the cancel', async () => {
  const log: string[] = [];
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
  const inTransit = {
    normalized_status: 'IN_TRANSIT',
    occurred_at: new Date(),
    received_at: new Date(),
  };
  // Ordering: the repeatable-read snapshot is taken at authorization (no event yet); the poller
  // then commits IN_TRANSIT without touching the shipment row (stored status stays PICKING, no
  // 40001); the cancel's row lock is granted after that commit.
  let committed = false;
  let eventWhere: unknown;
  const db = fakeDb(log, {
    'user.findFirst': () => ({ store_scopes: ['*'], warehouse_scopes: ['*'] }),
    'shipment.findFirst': () => shipment,
    'warehouse.findMany': () => [{ id: 'w-1', code: 'W1' }],
    lock: () => ((committed = true), [{ current_status: 'PICKING' }]),
    // The snapshot never sees the event: it was committed after the snapshot was taken.
    'shipmentEvent.findFirst': () => null,
    // A fresh read (outside the snapshot) sees every committed event.
    'db.shipmentEvent.findFirst': ((args: { where: unknown }) => (
      (eventWhere = args.where), committed ? inTransit : null
    )) as never,
    'carrierAccount.findFirst': () => ({ environment: 'sandbox' }),
    'shipmentCancelRequest.create': ((args: { data: object }) => ({
      ...request,
      ...args.data,
    })) as never,
  });
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  const svc = service(db, { cancel });
  await assert.rejects(svc.cancel(actor, S, body, key, R), (error: never) => {
    const response = (error as { getResponse?(): { error: { code: string } } }).getResponse?.();
    return response?.error.code === 'SHIPMENT_NOT_CANCELLABLE';
  });
  assert.equal(cancel.mock.callCount(), 0);
  assert.ok(!log.includes('shipmentCancelRequest.create'));
  // Read fresh after the lock is held, scoped to this merchant's shipment.
  assert.ok(log.indexOf('lock') < log.indexOf('db.shipmentEvent.findFirst'));
  assert.deepEqual(eventWhere, { shipment_id: S, shipment: { merchant_id: M } });
});
