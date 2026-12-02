import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { callEvent, type CarrierCallInput } from './carrier-call-recorder';
import { HEALTH_POLICY, NO_CALLS, evaluate, type CallStats } from './health-policy';
import { outageAction } from './outage-incidents';

const now = new Date('2026-12-02T08:00:00.000Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60000);
const stats = (s: Partial<CallStats>): CallStats => ({
  ...NO_CALLS,
  last_call_at: ago(1),
  last_success_at: ago(1),
  ...s,
});

test('AC-CAR-07-03 health status follows the documented thresholds', () => {
  const p = HEALTH_POLICY;
  const cases: [string, CallStats, string][] = [
    ['never called', NO_CALLS, 'UNKNOWN'],
    ['all good', stats({ calls: 20, failures: 0, p95: 800 }), 'HEALTHY'],
    ['rate at degraded', stats({ calls: 20, failures: 1, p95: 800 }), 'DEGRADED'],
    ['slow p95', stats({ calls: 20, failures: 0, p95: p.degradedP95Ms }), 'DEGRADED'],
    ['rate at down', stats({ calls: 10, failures: 5 }), 'DOWN'],
    ['too few to judge', stats({ calls: 4, failures: 4, p95: 9000 }), 'HEALTHY'],
    ['old success', stats({ last_success_at: ago(p.staleAfterMinutes + 1) }), 'STALE'],
    ['only failures', stats({ calls: 2, failures: 2, last_success_at: null }), 'STALE'],
  ];
  for (const [name, input, expected] of cases) {
    assert.equal(evaluate(input, now).status, expected, name);
  }
  const view = evaluate(stats({ calls: 3, failures: 1, last_failure_at: ago(2) }), now);
  assert.deepEqual(
    [view.error_rate, view.data_freshness_seconds, view.last_failure_at],
    [0.3333, 60, ago(2).toISOString()]
  );
  assert.equal(evaluate(NO_CALLS, now).error_rate, null);
});

test('AC-CAR-07-04 recorder rejects malformed events without echoing values', () => {
  const valid: CarrierCallInput = {
    merchant_id: randomUUID(),
    account_id: randomUUID(),
    operation: 'TRACKING_POLL',
    outcome: 'SUCCEEDED',
    latency_ms: 120,
  };
  assert.equal(callEvent(valid).operation, 'TRACKING_POLL');
  const secret = 'tok_SECRET_MARKER';
  const bad: [string, Partial<CarrierCallInput>][] = [
    ['merchant_id', { merchant_id: secret }],
    ['account_id', { account_id: 'x' }],
    ['operation', { operation: secret }],
    ['outcome', { outcome: 'UNSUPPORTED' as CarrierCallInput['outcome'] }],
    ['latency_ms', { latency_ms: -1 }],
    ['latency_ms', { latency_ms: 1.5 }],
    ['occurred_at', { occurred_at: new Date('invalid') }],
  ];
  for (const [field, patch] of bad) {
    assert.throws(
      () => callEvent({ ...valid, ...patch }),
      (err: Error) => err.message.endsWith(field) && !err.message.includes(secret)
    );
  }
});

test('AC-CAR-07-07 one incident per DOWN period; only answering calls end it', () => {
  const cases: [string, Parameters<typeof outageAction>, string | null][] = [
    ['turns DOWN', ['DOWN', null, ago(1)], 'OPEN'],
    ['stays DOWN', ['DOWN', ago(5), ago(1)], null],
    ['recovers', ['HEALTHY', ago(5), ago(1)], 'RESOLVE'],
    ['recovers slowly', ['DEGRADED', ago(5), ago(1)], 'RESOLVE'],
    ['falls silent', ['STALE', ago(5), ago(1)], null],
    ['no evidence', ['UNKNOWN', ago(5), null], null],
    ['healthy only before the outage', ['HEALTHY', ago(5), ago(20)], null],
    ['healthy without outage', ['HEALTHY', null, ago(1)], null],
  ];
  for (const [name, args, expected] of cases) assert.equal(outageAction(...args), expected, name);
});
