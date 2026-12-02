import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CarrierIsolationService } from './carrier-isolation.service';
import { CarrierIsolationError, type IsolationKey } from './isolation-policy';

const merchant = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const key = (accountId: string, merchantId = merchant, capability = 'quote'): IsolationKey => ({
  merchantId,
  accountId,
  capability,
});
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function setup(policy = {}) {
  let now = 1_000;
  const svc = new CarrierIsolationService(
    { failureThreshold: 2, openMs: 5_000, maxConcurrent: 2, timeoutMs: 1_000, ...policy },
    () => now
  );
  return { svc, advance: (ms: number) => (now += ms) };
}
const fail = () => Promise.reject(new Error('provider 502'));
const ok = () => Promise.resolve('ok');
const refused = (reason: string) => (err: unknown) =>
  err instanceof CarrierIsolationError && err.reason === reason && !err.callStarted;

test('AC-CAR-08-01 an open circuit on one account fails fast without blocking another account, shop or capability', async () => {
  const { svc } = setup();
  for (let i = 0; i < 2; i++) await assert.rejects(svc.run(key(A), fail), /provider 502/);
  let called = false;
  const spy = () => ((called = true), ok());
  const open = await svc.run(key(A), spy).catch((e: unknown) => e);
  assert.ok(refused('CIRCUIT_OPEN')(open) && !called);
  assert.equal((open as CarrierIsolationError).code, 'CARRIER_UNAVAILABLE');
  assert.equal((open as CarrierIsolationError).outcome, 'TEMPORARILY_UNAVAILABLE');
  assert.equal(await svc.run(key(B), ok), 'ok');
  assert.equal(await svc.run(key(A, other), ok), 'ok');
  assert.equal(await svc.run(key(A, merchant, 'track'), ok), 'ok');
  assert.deepEqual(
    svc.snapshot(merchant, [A, B]).map((c) => [c.accountId, c.capability, c.state]),
    [[A, 'quote', 'OPEN']]
  );
  assert.deepEqual(svc.snapshot(other, [A]), []);
});

test('AC-CAR-08-02 a saturated bulkhead refuses only its own account while others proceed', async () => {
  const { svc } = setup();
  const release: (() => void)[] = [];
  const hang = () => new Promise<string>((resolve) => release.push(() => resolve('late')));
  const held = [svc.run(key(A), hang), svc.run(key(A), hang)];
  await assert.rejects(svc.run(key(A), ok), refused('BULKHEAD_FULL'));
  assert.equal(await svc.run(key(B), ok), 'ok');
  assert.equal(svc.snapshot(merchant, [A])[0].inFlight, 2);
  release.forEach((r) => r());
  assert.deepEqual(await Promise.all(held), ['late', 'late']);
  assert.equal(await svc.run(key(A), ok), 'ok');
  assert.deepEqual(svc.snapshot(merchant, [A, B]), []);
});

test('AC-CAR-08-03 a timeout aborts the call, reports an unknown outcome and counts toward the circuit', async () => {
  const { svc } = setup({ timeoutMs: 20, failureThreshold: 1 });
  let signal: AbortSignal | undefined;
  const slow = (s: AbortSignal) => {
    signal = s;
    return new Promise<string>((resolve) => s.addEventListener('abort', () => resolve('x')));
  };
  const err = await svc.run(key(A), slow).catch((e: unknown) => e);
  assert.ok(err instanceof CarrierIsolationError && err.reason === 'TIMEOUT');
  assert.equal(err.code, 'CARRIER_TIMEOUT');
  assert.equal(err.outcome, 'OUTCOME_UNKNOWN');
  assert.ok(err.callStarted && signal?.aborted);
  await assert.rejects(svc.run(key(A), ok), refused('CIRCUIT_OPEN'));
  assert.equal(await svc.run(key(B), ok), 'ok');
});

test('AC-CAR-08-04 half-open admits one probe; success closes, failure reopens; rejections do not count', async () => {
  const { svc, advance } = setup();
  const rejection = new Error('VALIDATION');
  const isFailure = (e: unknown) => e !== rejection;
  for (let i = 0; i < 3; i++) {
    await assert.rejects(svc.run(key(A), () => Promise.reject(rejection), { isFailure }));
  }
  assert.deepEqual(svc.snapshot(merchant, [A]), []);
  for (let i = 0; i < 2; i++) await assert.rejects(svc.run(key(A), fail));
  advance(5_000);
  assert.equal(svc.snapshot(merchant, [A])[0].state, 'HALF_OPEN');
  await assert.rejects(svc.run(key(A), fail), /provider 502/);
  await assert.rejects(svc.run(key(A), ok), refused('CIRCUIT_OPEN'));
  advance(5_000);
  let finish: (v: string) => void = () => undefined;
  const probe = svc.run(key(A), () => new Promise<string>((r) => (finish = r)));
  await assert.rejects(svc.run(key(A), ok), refused('CIRCUIT_OPEN'));
  finish('probe');
  assert.equal(await probe, 'probe');
  assert.equal(await svc.run(key(A), ok), 'ok');
  assert.deepEqual(svc.snapshot(merchant, [A]), []);
});

test('AC-CAR-08-07 the route filter turns a non-HTTP error into 500 INTERNAL_ERROR without detail', async () => {
  const { CarrierIsolationErrorFilter } = await import('./carrier-isolation-error.filter');
  const sent: { status?: number; body?: unknown; headers: Record<string, string> } = {
    headers: {},
  };
  const res = {
    setHeader: (k: string, v: string) => (sent.headers[k.toLowerCase()] = v),
    status: (s: number) => ((sent.status = s), res),
    end: (b: string) => ((sent.body = JSON.parse(b)), res),
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-1' }),
      getResponse: () => res,
    }),
  };
  new CarrierIsolationErrorFilter().catch(new Error('db password=secret'), host as never);
  assert.equal(sent.status, 500);
  assert.deepEqual(sent.body, {
    error: { code: 'INTERNAL_ERROR', message: 'Đã có lỗi xảy ra', retryable: true },
    meta: { correlation_id: 'corr-1' },
  });
  assert.ok(!JSON.stringify(sent.body).includes('secret'));
});
