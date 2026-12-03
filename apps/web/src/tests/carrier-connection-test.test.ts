import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeAccepted,
  failureOf,
  isDateTime,
  retryAfterSeconds,
} from '@/features/carriers/connection-test';

// FEAT-CAR-04 Slice B (AC-CAR-04-09): the 202 decoder, failure mapping and cooldown parsing.
const ACCOUNT = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const COMMAND = '11111111-2222-4333-8444-555555555555';
const result = (extra: object = {}) => ({
  account_status: 'ACTIVE',
  checked_at: '2026-12-03T02:15:00.000Z',
  latency_ms: 312,
  error_code: null,
  capabilities: ['AUTHENTICATE', 'SHOP_ACCESS'],
  ...extra,
});
const body = (data: object, meta: object = { correlation_id: 'corr-1' }) => ({
  data: {
    command_id: COMMAND,
    resource_id: ACCOUNT,
    status: 'SUCCEEDED',
    result: result(),
    ...data,
  },
  meta,
});

test('a closed, consistent 202 is a result bound to the tested account', () => {
  const ok = decodeAccepted(body({}), ACCOUNT);
  assert.equal(ok?.kind, 'done');
  assert.equal(ok?.kind === 'done' && ok.result.capabilities.length, 2);
  const failed = decodeAccepted(
    body({
      status: 'FAILED',
      result: result({
        account_status: 'INVALID',
        error_code: 'CARRIER_AUTH_REQUIRED',
        capabilities: [],
      }),
    }),
    ACCOUNT.toUpperCase()
  );
  assert.equal(failed?.kind === 'done' && failed.status, 'FAILED');
  assert.deepEqual(decodeAccepted(body({ status: 'PENDING', result: null }), ACCOUNT), {
    kind: 'pending',
    correlationId: 'corr-1',
  });
});

test('any doubtful 202 is not a result', () => {
  const bad = [
    body({ resource_id: COMMAND }),
    body({ status: 'PENDING' }),
    body({ status: 'SUCCEEDED', result: null }),
    body({ result: result({ error_code: 'CARRIER_TIMEOUT' }) }),
    body({ status: 'FAILED', result: result({ error_code: null }) }),
    body({ status: 'FAILED', result: result({ error_code: 'SOMETHING_ELSE' }) }),
    body({ result: result({ capabilities: ['QUOTE'] }) }),
    body({ result: result({ capabilities: ['AUTHENTICATE', 'AUTHENTICATE'] }) }),
    body({ result: result({ latency_ms: 1.5 }) }),
    body({ result: result({ checked_at: '2026-02-30T00:00:00Z' }) }),
    body({ result: { ...result(), credential: 'x' } }),
    { ...body({}), extra: true },
    body({}, {}),
    body({ status: 'DONE' }),
  ];
  for (const b of bad) assert.equal(decodeAccepted(b, ACCOUNT), null, JSON.stringify(b));
});

test('failures map from the status line; only 409 and 503 read a known code', () => {
  assert.equal(failureOf(401, null), 'expired');
  assert.equal(failureOf(403, { error: { code: 'IDEMPOTENCY_CONFLICT' } }), 'forbidden');
  assert.equal(failureOf(404, null), 'not_found');
  assert.equal(failureOf(409, { error: { code: 'IDEMPOTENCY_CONFLICT' } }), 'key_conflict');
  assert.equal(
    failureOf(409, { error: { code: 'CARRIER_ACCOUNT_STATE_CONFLICT' } }),
    'state_conflict'
  );
  assert.equal(failureOf(429, null), 'rate_limited');
  assert.equal(
    failureOf(503, { error: { code: 'CARRIER_VERIFICATION_UNAVAILABLE' } }),
    'not_configured'
  );
  assert.equal(failureOf(503, { error: { code: 'SERVICE_UNAVAILABLE' } }), 'unavailable');
  assert.equal(failureOf(500, null), 'unavailable');
});

test('dates are strict RFC 3339 and Retry-After falls back to the 30 s cooldown', () => {
  assert.equal(isDateTime('2024-02-29T23:59:59.999Z'), true);
  assert.equal(isDateTime('2026-02-29T00:00:00Z'), false);
  assert.equal(isDateTime('2026-12-03T10:00:60Z'), false);
  assert.equal(isDateTime('2026-12-03 10:00:00Z'), false);
  assert.equal(retryAfterSeconds('12'), 12);
  assert.equal(retryAfterSeconds('0'), 30);
  assert.equal(retryAfterSeconds('1.5'), 30);
  assert.equal(retryAfterSeconds(null), 30);
});
