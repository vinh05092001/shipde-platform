import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  forgetOtherSessionEnd,
  readSessionEnd,
  replacesLookup,
  reportSessionEnd,
  resetSessionEnd,
  visibleSessionEnd,
} from '@/features/exceptions/session-end';

// FEAT-EXC-02 Slice B (D10, AC-EXC-02-08): the 401 record lives in module memory and every write
// is token-checked, so a late callback from an older session can never replace a newer record.
const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  },
});

/** A report whose id the server sent (null: the status line carried none yet). */
const server = (correlationId: string | null, request: string) => ({
  request,
  correlationId,
  server: correlationId !== null,
});
/** A report whose id the client generated because the answer carried none. */
const fallback = (correlationId: string, request: string) => ({
  request,
  correlationId,
  server: false,
});

let logouts = 0;
const logout = () => {
  logouts += 1;
  storage.delete('shipde_token');
};

/** The page signs in as `token`: storage holds it and the page reports the token change. */
function signIn(token: string) {
  storage.set('shipde_token', token);
  forgetOtherSessionEnd(token);
}

beforeEach(() => {
  storage.clear();
  logouts = 0;
  resetSessionEnd();
});

test("session A's late 401 body cannot erase session B's correlation id", () => {
  signIn('token-a');
  reportSessionEnd('token-a', server(null, 'req-a'), logout); // A's status line: signs A out, body held.
  assert.equal(logouts, 1);
  forgetOtherSessionEnd(null); // AppShell remount while signed out.
  signIn('token-b');
  assert.equal(readSessionEnd(), null);
  reportSessionEnd('token-b', server(null, 'req-b'), logout); // B's status line.
  reportSessionEnd('token-b', server('corr-b', 'req-b'), logout); // B's body.
  assert.equal(logouts, 2);
  forgetOtherSessionEnd(null);
  reportSessionEnd('token-a', server('corr-a', 'req-a'), logout); // A's body finally arrives.
  assert.deepEqual(readSessionEnd(), {
    token: 'token-b',
    request: 'req-b',
    correlationId: 'corr-b',
    server: true,
    stale: false,
  });
  assert.equal(logouts, 2);
});

test('a late 401 status line from an older session is dropped and signs nobody out', () => {
  signIn('token-a');
  signIn('token-b');
  reportSessionEnd('token-a', server('corr-a', 'req-a'), logout);
  assert.equal(readSessionEnd(), null);
  assert.equal(storage.get('shipde_token'), 'token-b');
  assert.equal(logouts, 0);
  reportSessionEnd('token-b', server(null, 'req-b'), logout);
  reportSessionEnd('token-a', server('corr-a', 'req-a'), logout);
  assert.deepEqual(readSessionEnd(), {
    token: 'token-b',
    request: 'req-b',
    correlationId: null,
    server: false,
    stale: false,
  });
});

test('the body of the same session fills in the correlation id after the status line', () => {
  signIn('token-a');
  reportSessionEnd('token-a', server(null, 'req-a'), logout);
  forgetOtherSessionEnd(null);
  reportSessionEnd('token-a', server('corr-a', 'req-a'), logout);
  assert.deepEqual(readSessionEnd(), {
    token: 'token-a',
    request: 'req-a',
    correlationId: 'corr-a',
    server: true,
    stale: false,
  });
  assert.equal(logouts, 1);
});

test("a stale tab's 401 keeps the newer stored session and is recorded as stale", () => {
  signIn('token-a');
  storage.set('shipde_token', 'token-newer'); // another tab signed in; this page still holds A.
  reportSessionEnd('token-a', server('corr-a', 'req-a'), logout);
  assert.deepEqual(readSessionEnd(), {
    token: 'token-a',
    request: 'req-a',
    correlationId: 'corr-a',
    server: true,
    stale: true,
  });
  assert.equal(storage.get('shipde_token'), 'token-newer');
  assert.equal(logouts, 0);
});

test('a new sign-in discards the previous record', () => {
  signIn('token-a');
  reportSessionEnd('token-a', server('corr-a', 'req-a'), logout);
  signIn('token-b');
  assert.equal(readSessionEnd(), null);
});

// Review round 4: after a filter change the replacement request (req-new) gets a 401 whose body
// names corr-current; then the superseded request (req-old) gets a 401 with no header and an
// unreadable body, so the client generates a code. The first 401 owns the record.
test("a second request's 401 never replaces the server's correlation id", () => {
  signIn('token-a');
  reportSessionEnd('token-a', server(null, 'req-new'), logout); // status line, no header
  reportSessionEnd('token-a', server('corr-current', 'req-new'), logout); // its body
  reportSessionEnd('token-a', server(null, 'req-old'), logout); // superseded status line
  reportSessionEnd('token-a', fallback('5b0c2f0e-0000-4000-8000-000000000001', 'req-old'), logout);
  assert.equal(readSessionEnd()?.correlationId, 'corr-current');
  assert.equal(readSessionEnd()?.request, 'req-new');
  assert.equal(logouts, 1);
});

test("another request's code never fills the owner's missing id", () => {
  signIn('token-a');
  reportSessionEnd('token-a', server(null, 'req-new'), logout);
  reportSessionEnd('token-a', server('corr-old', 'req-old'), logout);
  reportSessionEnd('token-a', fallback('5b0c2f0e-0000-4000-8000-000000000002', 'req-old'), logout);
  assert.equal(readSessionEnd()?.correlationId, null);
  reportSessionEnd('token-a', server('corr-new', 'req-new'), logout);
  assert.equal(readSessionEnd()?.correlationId, 'corr-new');
});

test('the same request upgrades its client fallback to the server id, never the reverse', () => {
  signIn('token-a');
  reportSessionEnd('token-a', fallback('5b0c2f0e-0000-4000-8000-000000000003', 'req-1'), logout);
  reportSessionEnd('token-a', server('corr-1', 'req-1'), logout);
  assert.deepEqual(readSessionEnd(), {
    token: 'token-a',
    request: 'req-1',
    correlationId: 'corr-1',
    server: true,
    stale: false,
  });
  reportSessionEnd('token-a', fallback('5b0c2f0e-0000-4000-8000-000000000004', 'req-1'), logout);
  reportSessionEnd('token-a', server('corr-2', 'req-1'), logout);
  assert.equal(readSessionEnd()?.correlationId, 'corr-1');
});

test('replacesLookup: only the same request, only to fill or upgrade', () => {
  const held = { request: 'r', correlationId: null, server: false };
  assert.equal(replacesLookup(held, fallback('c', 'r')), true);
  assert.equal(replacesLookup(held, server('s', 'other')), false);
  assert.equal(replacesLookup(held, server(null, 'r')), false);
  const client = { request: 'r', correlationId: 'c', server: false };
  assert.equal(replacesLookup(client, server('s', 'r')), true);
  assert.equal(replacesLookup(client, fallback('c2', 'r')), false);
  assert.equal(replacesLookup(client, server('s', 'other')), false);
  const sent = { request: 'r', correlationId: 's', server: true };
  assert.equal(replacesLookup(sent, server('s2', 'r')), false);
  assert.equal(replacesLookup(sent, fallback('c', 'r')), false);
});

// Coordinator item (round 4): A gets a 401 on /exceptions; B signs in on the login page (only
// AuthProvider sees the token change); B signs out on another page; Back to /exceptions, signed
// out. A's record must not show.
test("a sign-in on another page discards the older session's record", () => {
  signIn('token-a');
  reportSessionEnd('token-a', server('corr-a', 'req-a'), logout);
  forgetOtherSessionEnd(null); // AuthProvider: signed out by the 401
  assert.equal(visibleSessionEnd(readSessionEnd(), null)?.correlationId, 'corr-a');
  storage.set('shipde_token', 'token-b');
  forgetOtherSessionEnd('token-b'); // AuthProvider: B signed in on /login
  storage.delete('shipde_token');
  forgetOtherSessionEnd(null); // AuthProvider: B signed out on another page
  assert.equal(readSessionEnd(), null);
  assert.equal(visibleSessionEnd(readSessionEnd(), null), null);
});

test('signed out, only a record made in the latest sign-in is shown', () => {
  signIn('token-a');
  reportSessionEnd('token-a', server('corr-a', 'req-a'), logout);
  const record = readSessionEnd();
  signIn('token-b');
  forgetOtherSessionEnd(null);
  assert.equal(visibleSessionEnd(record, null), null); // even a held reference is not shown
  signIn('token-a'); // re-notifying the same token is not a new sign-in
  signIn('token-a');
  reportSessionEnd('token-a', server('corr-a2', 'req-a2'), logout);
  assert.equal(visibleSessionEnd(readSessionEnd(), null)?.correlationId, 'corr-a2');
});
