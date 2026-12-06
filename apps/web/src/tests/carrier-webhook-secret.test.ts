import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  checkBuiltInShopOwner,
  decodeBuiltInOwner,
  decodeWebhookSecret,
  DEFAULT_OVERLAP_SECONDS,
  MAX_OVERLAP_SECONDS,
  newWebhookRequestId,
  newWebhookRotateKey,
  revealWebhookSecret,
  rotateWebhookSecret,
  webhookSecretFailureOf,
} from '@/features/carriers/webhook-secret/api';
import {
  canManageWebhookSecret,
  formatOverlapSummary,
  parseOverlapInput,
} from '@/features/carriers/webhook-secret/labels';

// FEAT-TRK-01 Slice B (AC-TRK-01-07): unit tests for live built-in OWNER scope, overlap input
// validation, strict closed CarrierWebhookSecret decoder, failure mapping, abort and transport.
const SHOP = '11111111-1111-4111-8111-111111111111';
const OTHER_SHOP = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = '33333333-3333-4333-8333-333333333333';
const OTHER_ACCOUNT = '44444444-4444-4444-8444-444444444444';
const USER = '55555555-5555-4555-8555-555555555555';
const CUSTOM_ROLE = '66666666-6666-4666-8666-666666666666';

// Visibly synthetic 64-char hex fixtures (never real credentials).
const SYNTHETIC_V1 = '0000000011111111222222223333333344444444555555556666666677777777';
const SYNTHETIC_V2 = 'aaaaaaaaaaaaaaaa0000000000000000bbbbbbbbbbbbbbbb1111111111111111';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function secretBody(
  over: Record<string, unknown> = {},
  meta: Record<string, unknown> = { correlation_id: 'corr-wh-1' }
) {
  return {
    data: {
      account_id: ACCOUNT,
      key_version: 1,
      signature_prefix: 'v1',
      secret: SYNTHETIC_V1,
      secret_encoding: 'hex',
      previous_key_version: null,
      previous_expires_at: null,
      rotated_at: null,
      ...over,
    },
    meta,
  };
}

function meBody(over: Record<string, unknown> = {}, corr = 'corr-me-1') {
  return {
    data: {
      id: USER,
      merchant_id: SHOP,
      full_name: 'Chủ cửa hàng mẫu',
      role: 'OWNER',
      status: 'ACTIVE',
      custom_role_id: null,
      language: 'vi',
      timezone: 'Asia/Ho_Chi_Minh',
      ...over,
    },
    meta: { correlation_id: corr },
  };
}

test('missing active shop or unscoped account cannot manage a secret', () => {
  assert.equal(decodeBuiltInOwner(meBody(), null), 'not_owner');
  assert.equal(canManageWebhookSecret({ id: ACCOUNT, status: 'ACTIVE' }, SHOP), false);
  assert.equal(
    canManageWebhookSecret({ id: ACCOUNT, status: 'ACTIVE', scope: { shop_id: SHOP } }, null),
    false
  );
});

test('receipt must attest the exact overlap agreed to by the owner', () => {
  const receipt = secretBody({
    key_version: 2,
    signature_prefix: 'v2',
    previous_key_version: 1,
    rotated_at: '2026-12-06T07:00:00Z',
    previous_expires_at: '2026-12-06T09:00:00Z',
  });
  assert.equal(decodeWebhookSecret(receipt, ACCOUNT, 'rotate', 3600)?.ok, undefined);
});

test('AC-TRK-01-07 live built-in OWNER decoder enforces OWNER + custom_role_id=null + shop scope', () => {
  assert.equal(decodeBuiltInOwner(meBody(), SHOP), 'owner');
  assert.equal(decodeBuiltInOwner(meBody({ merchant_id: SHOP.toUpperCase() }), SHOP), 'owner');
  // Non-owner system roles and custom-role owners are denied.
  assert.equal(decodeBuiltInOwner(meBody({ role: 'OPS_CSKH' }), SHOP), 'not_owner');
  assert.equal(
    decodeBuiltInOwner(meBody({ role: 'OWNER', custom_role_id: CUSTOM_ROLE }), SHOP),
    'not_owner'
  );
  assert.equal(decodeBuiltInOwner(meBody({ merchant_id: OTHER_SHOP }), SHOP), 'not_owner');
  assert.equal(decodeBuiltInOwner(meBody({ status: 'SUSPENDED' }), SHOP), 'not_owner');
  // Missing or malformed custom_role_id fails closed as invalid.
  const withoutCustom = meBody();
  delete (withoutCustom.data as Record<string, unknown>).custom_role_id;
  assert.equal(decodeBuiltInOwner(withoutCustom, SHOP), 'invalid');
  assert.equal(decodeBuiltInOwner(meBody({ custom_role_id: '' }), SHOP), 'invalid');
  assert.equal(decodeBuiltInOwner({ data: [] }, SHOP), 'invalid');
});

test('AC-TRK-01-07 checkBuiltInShopOwner maps 200/401/403/503 and returns null when aborted', async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(meBody()), {
      status: 200,
      headers: { 'x-correlation-id': 'hdr-me' },
    })) as typeof fetch;
  assert.deepEqual(await checkBuiltInShopOwner('tok-1', SHOP), {
    kind: 'owner',
    correlationId: 'corr-me-1',
  });

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }), {
      status: 401,
      headers: { 'x-correlation-id': 'hdr-401' },
    })) as typeof fetch;
  assert.deepEqual(await checkBuiltInShopOwner('tok-1', SHOP), {
    kind: 'expired',
    correlationId: 'hdr-401',
  });

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { code: 'FORBIDDEN' } }), {
      status: 403,
      headers: { 'x-correlation-id': 'hdr-403' },
    })) as typeof fetch;
  assert.deepEqual(await checkBuiltInShopOwner('tok-1', SHOP), {
    kind: 'forbidden',
    correlationId: 'hdr-403',
  });

  globalThis.fetch = (async () => new Response('upstream error', { status: 503 })) as typeof fetch;
  const unavail = await checkBuiltInShopOwner('tok-1', SHOP);
  assert.equal(unavail?.kind, 'unavailable');
  assert.ok(unavail?.correlationId);

  const ac = new AbortController();
  ac.abort();
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return new Response(JSON.stringify(meBody()), { status: 200 });
  }) as typeof fetch;
  assert.equal(await checkBuiltInShopOwner('tok-1', SHOP, ac.signal), null);
});

test('AC-TRK-01-07 account eligibility blocks REVOKED, DRAFT and cross-shop rows across carriers', () => {
  for (const status of ['ACTIVE', 'TESTING', 'DEGRADED', 'EXPIRED', 'INVALID']) {
    for (const carrier_code of ['GHN', 'GHTK', 'VIETTEL_POST', 'JT']) {
      assert.equal(
        canManageWebhookSecret(
          { id: ACCOUNT, carrier_code, status, scope: { shop_id: SHOP } },
          SHOP
        ),
        true,
        `${carrier_code}:${status}`
      );
    }
  }
  assert.equal(
    canManageWebhookSecret({ id: ACCOUNT, status: 'REVOKED', scope: { shop_id: SHOP } }, SHOP),
    false
  );
  assert.equal(
    canManageWebhookSecret({ id: ACCOUNT, status: 'DRAFT', scope: { shop_id: SHOP } }, SHOP),
    false
  );
  assert.equal(
    canManageWebhookSecret({ id: ACCOUNT, status: 'ACTIVE', scope: { shop_id: OTHER_SHOP } }, SHOP),
    false
  );
  assert.equal(
    canManageWebhookSecret({ id: 'not-a-uuid', status: 'ACTIVE', scope: { shop_id: SHOP } }, SHOP),
    false
  );
});

test('AC-TRK-01-07 overlap_seconds input validates integer bounds 0..86400', () => {
  assert.equal(DEFAULT_OVERLAP_SECONDS, 3600);
  assert.equal(MAX_OVERLAP_SECONDS, 86400);
  assert.deepEqual(parseOverlapInput('0'), { ok: true, seconds: 0 });
  assert.deepEqual(parseOverlapInput('3600'), { ok: true, seconds: 3600 });
  assert.deepEqual(parseOverlapInput(' 86400 '), { ok: true, seconds: 86400 });
  for (const bad of ['', '   ', '-1', '86401', '3600.5', '1e3', 'abc', '999999']) {
    assert.equal(parseOverlapInput(bad).ok, false, `expected invalid for ${JSON.stringify(bad)}`);
  }
});

test('AC-TRK-01-07 strict decoder validates closed CarrierWebhookSecret schema and invariants', () => {
  const revealed = decodeWebhookSecret(secretBody(), ACCOUNT.toUpperCase(), 'reveal');
  assert.equal(revealed?.ok, true);
  if (revealed?.ok) {
    assert.equal(revealed.secret.key_version, 1);
    assert.equal(revealed.secret.signature_prefix, 'v1');
    assert.equal(revealed.correlationId, 'corr-wh-1');
  }

  const rotatedOverlap = decodeWebhookSecret(
    secretBody({
      key_version: 2,
      signature_prefix: 'v2',
      secret: SYNTHETIC_V2,
      previous_key_version: 1,
      previous_expires_at: '2026-12-06T08:00:00.000Z',
      rotated_at: '2026-12-06T07:00:00.000Z',
    }),
    ACCOUNT,
    'rotate',
    3600
  );
  assert.equal(rotatedOverlap?.ok, true);
  if (rotatedOverlap?.ok) {
    assert.match(formatOverlapSummary(rotatedOverlap.secret), /v1/);
  }

  const rotatedCutoff = decodeWebhookSecret(
    secretBody({
      key_version: 3,
      signature_prefix: 'v3',
      secret: SYNTHETIC_V2,
      previous_key_version: null,
      previous_expires_at: null,
      rotated_at: '2026-12-06T07:00:00.000Z',
    }),
    ACCOUNT,
    'rotate',
    0
  );
  assert.equal(rotatedCutoff?.ok, true);

  // Off-contract rejections:
  assert.equal(
    decodeWebhookSecret(secretBody({ account_id: OTHER_ACCOUNT }), ACCOUNT, 'reveal'),
    null
  );
  assert.equal(decodeWebhookSecret(secretBody({ extra: true }), ACCOUNT, 'reveal'), null);
  assert.equal(decodeWebhookSecret(secretBody({}, {}), ACCOUNT, 'reveal'), null);
  assert.equal(decodeWebhookSecret(secretBody({ secret: 'not-hex' }), ACCOUNT, 'reveal'), null);
  assert.equal(
    decodeWebhookSecret(secretBody({ secret: 'A'.repeat(64) }), ACCOUNT, 'reveal'),
    null
  );
  assert.equal(
    decodeWebhookSecret(secretBody({ secret_encoding: 'base64' }), ACCOUNT, 'reveal'),
    null
  );
  assert.equal(
    decodeWebhookSecret(secretBody({ key_version: 2, signature_prefix: 'v1' }), ACCOUNT, 'reveal'),
    null
  );
  assert.equal(
    decodeWebhookSecret(
      secretBody({ previous_key_version: 1, previous_expires_at: null }),
      ACCOUNT,
      'reveal'
    ),
    null
  );
  assert.equal(
    decodeWebhookSecret(
      secretBody({ previous_key_version: 1, previous_expires_at: '2026-02-30T00:00:00.000Z' }),
      ACCOUNT,
      'reveal'
    ),
    null
  );
  // Rotate-specific invariants:
  assert.equal(
    decodeWebhookSecret(
      secretBody({
        key_version: 1,
        signature_prefix: 'v1',
        rotated_at: '2026-12-06T07:00:00.000Z',
      }),
      ACCOUNT,
      'rotate',
      0
    ),
    null
  );
  assert.equal(
    decodeWebhookSecret(
      secretBody({ key_version: 2, signature_prefix: 'v2', rotated_at: null }),
      ACCOUNT,
      'rotate',
      0
    ),
    null
  );
  assert.equal(
    decodeWebhookSecret(
      secretBody({
        key_version: 2,
        signature_prefix: 'v2',
        previous_key_version: 1,
        previous_expires_at: '2026-12-06T08:00:00.000Z',
        rotated_at: '2026-12-06T07:00:00.000Z',
      }),
      ACCOUNT,
      'rotate',
      0
    ),
    null
  );
  assert.equal(
    decodeWebhookSecret(
      secretBody({
        key_version: 2,
        signature_prefix: 'v2',
        previous_key_version: null,
        previous_expires_at: null,
        rotated_at: '2026-12-06T07:00:00.000Z',
      }),
      ACCOUNT,
      'rotate',
      3600
    ),
    null
  );
});

test('AC-TRK-01-07 failure mapping classifies status line and canonical codes only', () => {
  const err = (code: string) => ({ error: { code, message: 'backend detail never rendered' } });
  assert.equal(webhookSecretFailureOf(401, null), 'expired');
  assert.equal(webhookSecretFailureOf(403, err('MFA_FRESH_AUTH_REQUIRED')), 'fresh_mfa');
  assert.equal(webhookSecretFailureOf(403, err('FORBIDDEN')), 'forbidden');
  assert.equal(webhookSecretFailureOf(400, null), 'invalid');
  assert.equal(webhookSecretFailureOf(413, null), 'invalid');
  assert.equal(webhookSecretFailureOf(404, null), 'not_found');
  assert.equal(webhookSecretFailureOf(409, err('IDEMPOTENCY_CONFLICT')), 'key_conflict');
  assert.equal(
    webhookSecretFailureOf(409, err('CARRIER_ACCOUNT_STATE_CONFLICT')),
    'state_conflict'
  );
  assert.equal(webhookSecretFailureOf(500, null), 'unknown');
  assert.equal(webhookSecretFailureOf(503, null), 'unknown');
});

test('AC-TRK-01-07 reveal and rotate honor CORS-safe headers, Idempotency-Key, correlation fallback and abort', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(secretBody()), {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': 'hdr-reveal' },
    });
  }) as typeof fetch;

  const rev = await revealWebhookSecret('tok-owner', ACCOUNT);
  assert.equal(rev?.ok, true);
  assert.match(
    calls[0].url,
    new RegExp(`/api/v1/carrier-accounts/${ACCOUNT}/webhook-secret/reveal$`)
  );
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(calls[0].init.body, undefined);
  const revHeaders = calls[0].init.headers as Record<string, string>;
  assert.equal(revHeaders.Authorization, 'Bearer tok-owner');
  assert.equal(revHeaders['Content-Type'], undefined);
  assert.equal(revHeaders['Idempotency-Key'], undefined);

  const key = newWebhookRotateKey();
  const reqId = newWebhookRequestId();
  assert.match(key, /^[\x21-\x7e]{16,128}$/);
  assert.match(reqId, /^[A-Za-z0-9._:-]{1,128}$/);

  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(
      JSON.stringify(
        secretBody(
          {
            key_version: 2,
            signature_prefix: 'v2',
            secret: SYNTHETIC_V2,
            previous_key_version: 1,
            previous_expires_at: '2026-12-06T08:00:00.000Z',
            rotated_at: '2026-12-06T07:00:00.000Z',
          },
          { correlation_id: 'corr-rot-2' }
        )
      ),
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }) as typeof fetch;

  const rot = await rotateWebhookSecret('tok-owner', ACCOUNT, {
    key,
    overlapSeconds: 3600,
    requestId: reqId,
  });
  assert.equal(rot?.ok, true);
  assert.match(
    calls[1].url,
    new RegExp(`/api/v1/carrier-accounts/${ACCOUNT}/webhook-secret/rotate$`)
  );
  const rotHeaders = calls[1].init.headers as Record<string, string>;
  assert.equal(rotHeaders['Idempotency-Key'], key);
  assert.equal(rotHeaders['Content-Type'], 'application/json');
  assert.equal(calls[1].init.body, JSON.stringify({ overlap_seconds: 3600 }));
  assert.ok(!calls[1].url.includes(SYNTHETIC_V2));

  // Header correlation fallback when body omits meta, and client requestId fallback on network error.
  globalThis.fetch = (async () =>
    new Response('proxy error', {
      status: 503,
      headers: { 'x-correlation-id': 'hdr-503' },
    })) as typeof fetch;
  assert.deepEqual(
    await rotateWebhookSecret('tok-owner', ACCOUNT, {
      key,
      overlapSeconds: 3600,
      requestId: reqId,
    }),
    { ok: false, failure: 'unknown', correlationId: 'hdr-503' }
  );

  globalThis.fetch = (async () => {
    throw new TypeError('network down');
  }) as typeof fetch;
  assert.deepEqual(
    await rotateWebhookSecret('tok-owner', ACCOUNT, {
      key,
      overlapSeconds: 3600,
      requestId: reqId,
    }),
    { ok: false, failure: 'unknown', correlationId: reqId }
  );

  // Aborted request returns null so callers drop stale results.
  const ac = new AbortController();
  ac.abort();
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return new Response(JSON.stringify(secretBody()), { status: 200 });
  }) as typeof fetch;
  assert.equal(await revealWebhookSecret('tok-owner', ACCOUNT, ac.signal), null);
});
