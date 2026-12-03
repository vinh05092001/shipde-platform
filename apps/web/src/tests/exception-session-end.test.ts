import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  forgetOtherSessionEnd,
  readSessionEnd,
  reportSessionEnd,
  resetSessionEnd,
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
  reportSessionEnd('token-a', null, logout); // A's status line: signs A out, body held.
  assert.equal(logouts, 1);
  forgetOtherSessionEnd(null); // AppShell remount while signed out.
  signIn('token-b');
  assert.equal(readSessionEnd(), null);
  reportSessionEnd('token-b', null, logout); // B's status line.
  reportSessionEnd('token-b', 'corr-b', logout); // B's body.
  assert.equal(logouts, 2);
  forgetOtherSessionEnd(null);
  reportSessionEnd('token-a', 'corr-a', logout); // A's body finally arrives.
  assert.deepEqual(readSessionEnd(), { token: 'token-b', correlationId: 'corr-b', stale: false });
  assert.equal(logouts, 2);
});

test('a late 401 status line from an older session is dropped and signs nobody out', () => {
  signIn('token-a');
  signIn('token-b');
  reportSessionEnd('token-a', 'corr-a', logout);
  assert.equal(readSessionEnd(), null);
  assert.equal(storage.get('shipde_token'), 'token-b');
  assert.equal(logouts, 0);
  reportSessionEnd('token-b', null, logout);
  reportSessionEnd('token-a', 'corr-a', logout);
  assert.deepEqual(readSessionEnd(), { token: 'token-b', correlationId: null, stale: false });
});

test('the body of the same session fills in the correlation id after the status line', () => {
  signIn('token-a');
  reportSessionEnd('token-a', null, logout);
  forgetOtherSessionEnd(null);
  reportSessionEnd('token-a', 'corr-a', logout);
  assert.deepEqual(readSessionEnd(), { token: 'token-a', correlationId: 'corr-a', stale: false });
  assert.equal(logouts, 1);
});

test("a stale tab's 401 keeps the newer stored session and is recorded as stale", () => {
  signIn('token-a');
  storage.set('shipde_token', 'token-newer'); // another tab signed in; this page still holds A.
  reportSessionEnd('token-a', 'corr-a', logout);
  assert.deepEqual(readSessionEnd(), { token: 'token-a', correlationId: 'corr-a', stale: true });
  assert.equal(storage.get('shipde_token'), 'token-newer');
  assert.equal(logouts, 0);
});

test('a new sign-in discards the previous record', () => {
  signIn('token-a');
  reportSessionEnd('token-a', 'corr-a', logout);
  signIn('token-b');
  assert.equal(readSessionEnd(), null);
});
