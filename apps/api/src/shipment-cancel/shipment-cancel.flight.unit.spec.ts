import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import { requestHash } from './cancel-input';
import {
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
  shipmentRow,
} from './shipment-cancel.unit-support';

/** FEAT-SHP-06 D6: one carrier call in flight per request. */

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

for (const status of ['PENDING', 'MANUAL_REQUIRED']) {
  test(`D6: a late confirmation settles a reconciliation request in ${status}`, async (t) => {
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
    // Attempt 2 either holds the claim or has handed a permanently refused lookup to the operator.
    Object.assign(row, { status, attempt: 2 });
    carrier.resolve({ kind: 'SUCCEEDED' });
    for (let i = 0; i < 5; i++) await flush();
    assert.deepEqual(writes, [
      'PENDING->OUTCOME_UNKNOWN',
      `${status}->CANCELLED`,
      'shipment->CANCELLED',
    ]);
  });
}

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
  const shipment = shipmentRow();
  const answers = recorder(writes, row);
  const claim = answers['shipmentCancelRequest.updateMany'];
  const attempts: number[] = [];
  Object.assign(answers, {
    'user.findFirst': () => ({ store_scopes: ['*'], warehouse_scopes: ['*'] }),
    lock: () => [shipment],
    'warehouse.findMany': () => [{ id: 'w-1', code: 'W1' }],
    'shipment.findFirst': () => ({ id: S, branch_id: null, warehouse_id: 'W1' }),
    'carrierAccount.findFirst': () => ({ environment: 'sandbox', permission_profile: 'ACTION' }),
    'shipmentCancelRequest.findFirst': () => ({ ...row }),
    // FEAT-LBL-03: the confirmed outcome voids the label in the same transaction.
    'shipmentLabelVoid.createManyAndReturn': () => [{ id: 'void-1' }],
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

test('AC-CAR-13-10: an unsupported J&T cancel lookup records manual action without resending', async () => {
  const writes: string[] = [];
  const row = { ...request, attempt: 2 };
  const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
  const lookup = mock.fn(async () => ({ kind: 'UNSUPPORTED' }));
  const svc = service(fakeDb([], recorder(writes, row)), { cancel, lookup });
  (svc as unknown as { begin: () => unknown }).begin = async () => ({
    ...plan,
    kind: 'RECONCILE',
    request: row,
    target: { ...plan.target, carrier_code: 'JT' },
  });
  const answered = await svc.cancel(actor, S, body, key, R);
  assert.equal(answered.data.status, 'MANUAL_REQUIRED');
  assert.equal(answered.data.next_action, 'CANCEL_ON_CARRIER_PORTAL');
  assert.deepEqual(writes, ['PENDING->MANUAL_REQUIRED']);
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(cancel.mock.callCount(), 0);
});

for (const carrier_code of ['GHTK', 'GHN', 'VIETTEL_POST', 'JT']) {
  test(`FEAT-CAR-11 review 2f46: a ${carrier_code} cancel whose lookup is no longer supported goes to manual`, async () => {
    const writes: string[] = [];
    const row = { ...request, attempt: 2 };
    const cancel = mock.fn(async () => ({ kind: 'SUCCEEDED' }));
    const lookup = mock.fn(async () => ({ kind: 'CANCELLED' }));
    const svc = service(fakeDb([], recorder(writes, row)), {
      cancel,
      lookup,
      supportsLookup: () => false,
    });
    (svc as unknown as { begin: () => unknown }).begin = async () => ({
      ...plan,
      kind: 'RECONCILE',
      request: row,
      target: { ...plan.target, carrier_code },
    });
    const answered = await svc.cancel(actor, S, body, key, R);
    assert.equal(answered.data.status, 'MANUAL_REQUIRED');
    assert.deepEqual(writes, ['PENDING->MANUAL_REQUIRED']);
    assert.equal(lookup.mock.callCount(), 0);
    assert.equal(cancel.mock.callCount(), 0);
  });
}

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
