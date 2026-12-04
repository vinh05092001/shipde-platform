import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  canRevoke,
  canRotate,
  credentialFailureOf,
  credentialStateLabel,
  decodeLifecycle,
  EXPIRY_NOT_TRACKED,
  resultText,
  sendCredentialCommand,
} from '@/features/carriers/credential';

// FEAT-CAR-05 Slice B (AC-CAR-05-07): the credential column, action eligibility, the closed
// 200 decoder, failure mapping and the request the browser sends.
const ACCOUNT = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const body = (data: object, meta: object = { correlation_id: 'corr-1' }) => ({
  data: { id: ACCOUNT, status: 'TESTING', credential_version: 2, ...data },
  meta,
});
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('AC-CAR-05-07 the column derives the credential state and shows no invented expiry', () => {
  assert.equal(credentialStateLabel('ACTIVE'), 'Đang dùng');
  assert.equal(credentialStateLabel('TESTING'), 'Token mới, chờ kiểm tra kết nối');
  assert.match(credentialStateLabel('EXPIRED'), /hết hạn/);
  assert.match(credentialStateLabel('REVOKED'), /thu hồi/);
  assert.equal(credentialStateLabel('DRAFT'), 'Chưa kết nối xong');
  assert.equal(credentialStateLabel(undefined), 'Chưa kết nối xong');
  assert.equal(EXPIRY_NOT_TRACKED, 'Hạn dùng: chưa theo dõi');
});

test('AC-CAR-05-07 actions follow the API: rotate on live GHN states, revoke until revoked', () => {
  for (const status of ['TESTING', 'ACTIVE', 'DEGRADED', 'EXPIRED', 'INVALID'])
    assert.equal(canRotate({ id: ACCOUNT, carrier_code: 'GHN', status }), true, status);
  assert.equal(canRotate({ id: ACCOUNT, carrier_code: 'GHN', status: 'REVOKED' }), false);
  assert.equal(canRotate({ id: ACCOUNT, carrier_code: 'GHN', status: 'DRAFT' }), false);
  assert.equal(canRotate({ id: ACCOUNT, carrier_code: 'GHTK', status: 'ACTIVE' }), false);
  assert.equal(canRevoke({ id: ACCOUNT, status: 'DRAFT' }), true);
  assert.equal(canRevoke({ id: ACCOUNT, status: 'REVOKED' }), false);
});

test('AC-CAR-05-07 a closed 200 is bound to the account and the operation', () => {
  const rotated = decodeLifecycle(body({}), ACCOUNT.toUpperCase(), 'rotate');
  assert.deepEqual(rotated, {
    ok: true,
    result: { id: ACCOUNT, status: 'TESTING', credential_version: 2 },
    correlationId: 'corr-1',
  });
  assert.ok(rotated?.ok && /phiên bản 2/.test(resultText(rotated.result)));
  const revoked = body({ status: 'REVOKED', credential_version: null });
  assert.equal(decodeLifecycle(revoked, ACCOUNT, 'revoke')?.ok, true);
  // Wrong operation, wrong account, extra key, missing correlation or a zero version: not a result.
  assert.equal(decodeLifecycle(revoked, ACCOUNT, 'rotate'), null);
  assert.equal(decodeLifecycle(body({}), ACCOUNT, 'revoke'), null);
  assert.equal(decodeLifecycle(body({ id: ACCOUNT.replace('7d', '8d') }), ACCOUNT, 'rotate'), null);
  assert.equal(decodeLifecycle(body({ token: 'x' }), ACCOUNT, 'rotate'), null);
  assert.equal(decodeLifecycle(body({}, {}), ACCOUNT, 'rotate'), null);
  assert.equal(decodeLifecycle(body({ credential_version: 0 }), ACCOUNT, 'rotate'), null);
});

test('AC-CAR-05-07 failures come from the status line and known codes only', () => {
  const err = (code: string) => ({ error: { code, message: 'server text' } });
  assert.equal(credentialFailureOf(401, null), 'expired');
  assert.equal(credentialFailureOf(403, err('MFA_FRESH_AUTH_REQUIRED')), 'fresh_mfa');
  assert.equal(credentialFailureOf(403, err('FORBIDDEN')), 'forbidden');
  assert.equal(credentialFailureOf(400, null), 'invalid');
  assert.equal(credentialFailureOf(413, null), 'invalid');
  assert.equal(credentialFailureOf(404, null), 'not_found');
  assert.equal(credentialFailureOf(409, err('IDEMPOTENCY_CONFLICT')), 'key_conflict');
  assert.equal(credentialFailureOf(409, err('CARRIER_ACCOUNT_STATE_CONFLICT')), 'state_conflict');
  assert.equal(credentialFailureOf(500, null), 'unknown');
  assert.equal(credentialFailureOf(503, null), 'unknown');
});

test('AC-CAR-05-07 rotation sends the token once in the body with the key; revoke sends none', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body({})), { status: 200 });
  }) as typeof fetch;
  const key = 'car05-rotate-0123456789abcdef';
  const outcome = await sendCredentialCommand('tok-1', ACCOUNT, {
    operation: 'rotate',
    key,
    credential: 'secret-token',
  });
  assert.equal(outcome.ok, true);
  const [rotate] = calls;
  assert.match(rotate.url, new RegExp(`/api/v1/carrier-accounts/${ACCOUNT}/credential/rotate$`));
  const headers = rotate.init.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], key);
  assert.equal(headers.Authorization, 'Bearer tok-1');
  assert.equal(rotate.init.body, JSON.stringify({ credential: { token: 'secret-token' } }));
  assert.ok(!rotate.url.includes('secret-token'));

  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(
      JSON.stringify({
        error: { code: 'MFA_FRESH_AUTH_REQUIRED' },
        meta: { correlation_id: 'c-9' },
      }),
      { status: 403 }
    );
  }) as typeof fetch;
  const denied = await sendCredentialCommand('tok-1', ACCOUNT, { operation: 'revoke' });
  assert.deepEqual(denied, { ok: false, failure: 'fresh_mfa', correlationId: 'c-9' });
  assert.match(calls[1].url, /\/credential\/revoke$/);
  assert.equal(calls[1].init.body, undefined);
  assert.equal((calls[1].init.headers as Record<string, string>)['Idempotency-Key'], undefined);

  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as typeof fetch;
  const lost = await sendCredentialCommand('tok-1', ACCOUNT, { operation: 'revoke' });
  assert.deepEqual(lost, { ok: false, failure: 'unknown', correlationId: null });
});
