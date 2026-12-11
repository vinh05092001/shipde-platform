import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { newIdempotencyKey, submitClaim } from '@/features/claim-submit/submit-claim-api';

// FEAT-CLM-03 Slice B (D10, D11, D13): the request the confirm dialog sends.
const storage = new Map<string, string>();
const events = new EventTarget();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  },
});

const CLAIM = '11111111-1111-4111-8111-111111111111';
const OWNER = { token: 'session-token', merchantId: 'shop-a' };
const KEY = 'idempotency-key-fixture';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let sent: { url: string; init: RequestInit }[] = [];

function respond(answer: () => Promise<Response>) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return answer();
  }) as typeof fetch;
}

beforeEach(() => {
  storage.clear();
  storage.set('shipde_session_ref', OWNER.token);
  storage.set('shipde_merchant', JSON.stringify({ id: OWNER.merchantId }));
  sent = [];
});

test('AC-CLM-03-08: one POST with exactly {"confirm":true}, the bearer token and the key', async () => {
  respond(async () => Response.json({ error: { code: 'CLAIM_INCOMPLETE' } }, { status: 409 }));
  const outcome = await submitClaim(OWNER, CLAIM, KEY, new AbortController().signal);
  assert.equal(outcome.kind, 'incomplete');
  assert.equal(sent.length, 1);
  const [{ url, init }] = sent;
  assert.ok(url.endsWith(`/api/v1/claims/${CLAIM}/submit`));
  assert.equal(init.method, 'POST');
  assert.equal(init.body, '{"confirm":true}');
  const headers = init.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], KEY);
  assert.equal(headers.Authorization, 'Bearer session-token');
  assert.equal(headers['Content-Type'], 'application/json');
});

test('D10: the key is 32 lowercase hex characters, new each time', () => {
  const a = newIdempotencyKey();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, newIdempotencyKey());
});

test('D10: a path id is encoded, so it cannot leave the submit route', async () => {
  respond(async () => new Response(null, { status: 404 }));
  await submitClaim(OWNER, '../x?y', KEY, new AbortController().signal);
  assert.ok(sent[0].url.endsWith('/api/v1/claims/..%2Fx%3Fy/submit'));
});

test('AC-CLM-03-15: a network error is unknown with a client lookup code (UUID v4)', async () => {
  respond(async () => {
    throw new TypeError('Failed to fetch');
  });
  const outcome = await submitClaim(OWNER, CLAIM, KEY, new AbortController().signal);
  assert.equal(outcome.kind, 'unknown');
  assert.match(outcome.correlationId, UUID_V4);
});

test('AC-CLM-03-15: a 503 without body code uses the x-correlation-id header', async () => {
  respond(
    async () => new Response('oops', { status: 503, headers: { 'x-correlation-id': 'corr-h' } })
  );
  const outcome = await submitClaim(OWNER, CLAIM, KEY, new AbortController().signal);
  assert.deepEqual(outcome, { kind: 'unknown', correlationId: 'corr-h' });
});

test('AC-CLM-03-14: nothing is sent for a session another tab replaced', async () => {
  respond(async () => new Response(null, { status: 200 }));
  storage.set('shipde_session_ref', 'other-token');
  const outcome = await submitClaim(OWNER, CLAIM, KEY, new AbortController().signal);
  assert.equal(outcome.kind, 'replaced');
  assert.equal(outcome.sent, false);
  assert.equal(sent.length, 0);
});

test('AC-CLM-03-14: a 401 for the stored session is a session outcome with its lookup code', async () => {
  respond(async () =>
    Response.json(
      {
        error: { code: 'SESSION_INVALID', next_action: 'LOGIN' },
        meta: { correlation_id: 'corr-401' },
      },
      { status: 401 }
    )
  );
  const outcome = await submitClaim(OWNER, CLAIM, KEY, new AbortController().signal);
  assert.deepEqual(outcome, { kind: 'session', correlationId: 'corr-401' });
});

test('an unset deadline blocks the claim rather than reporting expiry', async () => {
  respond(async () =>
    Response.json({ error: { code: 'CLAIM_DEADLINE_NOT_RECORDED' } }, { status: 409 })
  );
  const outcome = await submitClaim(OWNER, CLAIM, KEY, new AbortController().signal);
  assert.equal(outcome.kind, 'deadline-unset');
});
