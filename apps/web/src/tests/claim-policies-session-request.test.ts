import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as session from '@/features/claim-policies/session-request';
import { loadAuthorAccess } from '@/features/claim-policies/create-draft-api';

// FEAT-CLP-01 Slice B2, review round 4 (D22): a `replaced` decision is made at the status line and
// never waits for a body; only a 401 for the still-stored token waits for its body.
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

/** The token AND shop every request below is bound to (review round 7: a shop is part of it). */
const OWNER = { token: 'session-token', merchantId: 'shop-a' };

/** Another tab switches shop under the same token: this tab gets a `storage` event for it. */
function switchShopFromOtherTab() {
  storage.set('shipde_merchant', JSON.stringify({ id: 'shop-b' }));
  events.dispatchEvent(Object.assign(new Event('storage'), { key: 'shipde_merchant' }));
}

/** Another tab signs in: the stored token changes and this tab gets a `storage` event. */
function swapFromOtherTab() {
  storage.set('shipde_session_ref', 'newer-token');
  events.dispatchEvent(Object.assign(new Event('storage'), { key: 'shipde_session_ref' }));
}

/** A response whose headers have arrived but whose body stays open until released. */
function stalled(status: number) {
  let release: (text: string) => void = () => {};
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      release = (text) => {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      };
    },
    cancel() {
      cancelled = true;
    },
  });
  const response = new Response(body, {
    status,
    headers: { 'content-type': 'application/json', 'x-correlation-id': `h-${status}` },
  });
  return { response, release: (t: string) => release(t), cancelled: () => cancelled };
}

const PENDING = Symbol('pending');
/** What the promise has settled to after the event loop has had time to run, or PENDING. */
async function settledSoon<T>(promise: Promise<T>): Promise<T | typeof PENDING> {
  return Promise.race([promise, new Promise<typeof PENDING>((r) => setTimeout(r, 50, PENDING))]);
}

beforeEach(() => {
  storage.clear();
  storage.set('shipde_session_ref', 'session-token');
  storage.set('shipde_merchant', JSON.stringify({ id: 'shop-a' }));
});

const STATUSES = [200, 201, 400, 401, 403, 409, 500, 503];

test('the status-line table: every status for a replaced token resolves there', () => {
  for (const status of STATUSES) {
    assert.deepEqual(session.stepAtStatusLine(status, false), { resolve: 'replaced' }, `${status}`);
    assert.deepEqual(
      session.stepAtStatusLine(status, true),
      { readBody: true, then: status === 401 ? 'expired' : 'answered' },
      `${status}`
    );
  }
});

for (const status of STATUSES) {
  test(`${status} for a token replaced before the status line: replaced at once, body cancelled`, async () => {
    const answer = stalled(status);
    globalThis.fetch = async () => {
      storage.set('shipde_session_ref', 'newer-token');
      return answer.response;
    };
    const result = await settledSoon(
      session.sessionRequest(OWNER, '/x', { signal: new AbortController().signal })
    );
    assert.deepEqual(result, {
      outcome: 'replaced',
      status,
      body: null,
      headerCorrelation: `h-${status}`,
    });
    assert.equal(answer.cancelled(), true);
  });

  test(`${status} for the stored token with a stalled body: waits, then a swap decides replaced`, async () => {
    const answer = stalled(status);
    globalThis.fetch = async () => answer.response;
    const seen: number[] = [];
    const request = session.sessionRequest(OWNER, '/x', {
      signal: new AbortController().signal,
      onStatus: (s) => seen.push(s),
    });
    assert.equal(await settledSoon(request), PENDING);
    assert.deepEqual(seen, [status]);
    swapFromOtherTab();
    assert.deepEqual(await settledSoon(request), {
      outcome: 'replaced',
      status,
      body: null,
      headerCorrelation: `h-${status}`,
    });
    assert.equal(answer.cancelled(), true);
  });

  test(`${status} for the stored token: the released body decides ${status === 401 ? 'expired' : 'answered'}`, async () => {
    const answer = stalled(status);
    globalThis.fetch = async () => answer.response;
    const request = session.sessionRequest(OWNER, '/x', {
      signal: new AbortController().signal,
    });
    answer.release(JSON.stringify({ meta: { correlation_id: 'corr-body' } }));
    assert.deepEqual(await settledSoon(request), {
      outcome: status === 401 ? 'expired' : 'answered',
      status,
      body: { meta: { correlation_id: 'corr-body' } },
      headerCorrelation: `h-${status}`,
    });
  });
}

test('a token replaced before sending sends nothing', async () => {
  let sent = 0;
  globalThis.fetch = async () => {
    sent += 1;
    return new Response('{}');
  };
  storage.set('shipde_session_ref', 'newer-token');
  const result = await session.sessionRequest(OWNER, '/x', {
    signal: new AbortController().signal,
  });
  assert.deepEqual(result, {
    outcome: 'replaced',
    status: null,
    body: null,
    headerCorrelation: null,
  });
  assert.equal(sent, 0);
});

// The round 4 repro: /me drops its connection, another tab replaces the token, then /roles
// answers 401 headers and keeps its body open. The check must end `replaced`, not stay checking.
test('permission check: /me network failure, swap, /roles 401 with a stalled body is replaced', async () => {
  const roles = stalled(401);
  globalThis.fetch = async (input) => {
    if (String(input).endsWith('/api/v1/me')) throw new TypeError('Failed to fetch');
    storage.set('shipde_session_ref', 'newer-token');
    return roles.response;
  };
  const access = loadAuthorAccess(OWNER, new AbortController().signal);
  assert.deepEqual(await settledSoon(access), { access: 'replaced' });
  assert.equal(roles.cancelled(), true);
  assert.equal(storage.get('shipde_session_ref'), 'newer-token');
});

test('permission check: a stored-token 401 waiting for its body yields to a later swap', async () => {
  const roles = stalled(401);
  let failMe: (e: Error) => void = () => {};
  globalThis.fetch = async (input) => {
    if (String(input).endsWith('/api/v1/me'))
      return new Promise<Response>((_, reject) => {
        failMe = reject;
      });
    return roles.response;
  };
  const access = loadAuthorAccess(OWNER, new AbortController().signal);
  assert.equal(await settledSoon(access), PENDING);
  // Same-tab swap (no storage event): the next request event still sees the token is gone.
  storage.set('shipde_session_ref', 'newer-token');
  failMe(new TypeError('Failed to fetch'));
  assert.deepEqual(await settledSoon(access), { access: 'replaced' });
});

test('permission check: a stored-token 401 with a stalled body still waits for its correlation id', async () => {
  const me = stalled(401);
  globalThis.fetch = async (input) => {
    if (String(input).endsWith('/api/v1/me')) return me.response;
    throw new TypeError('Failed to fetch');
  };
  const access = loadAuthorAccess(OWNER, new AbortController().signal);
  assert.equal(await settledSoon(access), PENDING);
  me.release(JSON.stringify({ meta: { correlation_id: 'corr-401' } }));
  assert.deepEqual(await settledSoon(access), { access: 'expired', correlationId: 'corr-401' });
});

// Review round 7 (D22): the owner is the token AND shop. The same token under another shop is a
// replaced session at every step, so no answer for shop A is ever used once shop B is stored.
for (const status of STATUSES) {
  test(`${status} after a same-token shop switch before the status line: replaced, body cancelled`, async () => {
    const answer = stalled(status);
    globalThis.fetch = async () => {
      storage.set('shipde_merchant', JSON.stringify({ id: 'shop-b' }));
      return answer.response;
    };
    const seen: number[] = [];
    const result = await settledSoon(
      session.sessionRequest(OWNER, '/x', {
        signal: new AbortController().signal,
        onStatus: (s) => seen.push(s),
      })
    );
    assert.equal((result as session.SessionAnswer).outcome, 'replaced');
    assert.deepEqual(seen, []);
    assert.equal(answer.cancelled(), true);
  });

  test(`${status} with a stalled body: a same-token shop switch decides replaced`, async () => {
    const answer = stalled(status);
    globalThis.fetch = async () => answer.response;
    const request = session.sessionRequest(OWNER, '/x', { signal: new AbortController().signal });
    assert.equal(await settledSoon(request), PENDING);
    switchShopFromOtherTab();
    assert.equal(((await settledSoon(request)) as session.SessionAnswer).outcome, 'replaced');
    assert.equal(answer.cancelled(), true);
  });
}

test('a 201 body read after a same-tab shop switch (no storage event) is replaced', async () => {
  const answer = stalled(201);
  globalThis.fetch = async () => answer.response;
  const request = session.sessionRequest(OWNER, '/x', { signal: new AbortController().signal });
  assert.equal(await settledSoon(request), PENDING);
  storage.set('shipde_merchant', JSON.stringify({ id: 'shop-b' }));
  answer.release(JSON.stringify({ meta: { correlation_id: 'corr-201' } }));
  assert.equal(((await settledSoon(request)) as session.SessionAnswer).outcome, 'replaced');
});

test('an owner whose shop is not the stored one sends nothing', async () => {
  let sent = 0;
  globalThis.fetch = async () => {
    sent += 1;
    return new Response('{}');
  };
  const other = { token: 'session-token', merchantId: 'shop-b' };
  const result = await session.sessionRequest(other, '/x', {
    signal: new AbortController().signal,
  });
  assert.equal(result.outcome, 'replaced');
  assert.equal(sent, 0);
  assert.equal(session.screenOwner('session-token')?.merchantId, 'shop-a');
  assert.equal(session.screenOwner('other-token'), null);
});
