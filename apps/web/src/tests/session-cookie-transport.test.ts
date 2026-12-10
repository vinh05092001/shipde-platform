import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BROWSER_API,
  SESSION_REFERENCE_KEY,
  sessionFetch,
  storeBrowserSession,
} from '@/lib/session-transport';

const SID = '6f2bca6c-32df-4677-8a0a-b2a8a4ababe3';
const EXP = Math.floor(Date.now() / 1000) + 3600;
const token = (scope?: string) =>
  `v1.${btoa(JSON.stringify({ sid: SID, exp: EXP, scope }))}.test-only`;

test('only display data and the non-credential reference are persisted', () => {
  const storage = new Map<string, string>([['shipde_token', 'legacy-fixture']]);
  const writer = { setItem: storage.set.bind(storage), removeItem: storage.delete.bind(storage) };
  const bearer = token();
  const reference = storeBrowserSession(writer, bearer, { name: 'Test' }, { id: 'shop' });
  assert.equal(reference, `cookie-session.${SID}.${EXP}`);
  assert.equal(storage.get(SESSION_REFERENCE_KEY), reference);
  assert.equal(storage.get('shipde_token'), undefined);
  assert.ok([...storage.values()].every((value) => !value.includes(bearer)));
  const setup = token('setup');
  assert.equal(storeBrowserSession(writer, setup, {}, null), null);
  assert.ok([...storage.values()].every((value) => !value.includes(setup)));
});

test('cookie transport strips the pseudo-bearer, binds the expected session and never follows redirects', async (t) => {
  const calls = t.mock.method(globalThis, 'fetch', async () => new Response());
  const authorization = `Bearer cookie-session.${SID}.${EXP}`;
  await sessionFetch(`${BROWSER_API}/api/v1/me`, { headers: { Authorization: authorization } });
  assert.equal(calls.mock.callCount(), 1);
  const [, options] = calls.mock.calls[0].arguments as unknown as [string, RequestInit];
  const headers = new Headers(options.headers);
  assert.equal(headers.has('Authorization'), false);
  assert.equal(headers.get('X-ShipDe-Session'), SID);
  assert.equal(options.credentials, 'include');
  assert.equal(options.redirect, 'error');
  await sessionFetch('https://elsewhere.example.invalid/api/v1/me', {
    headers: { Authorization: authorization },
  });
  assert.equal(calls.mock.callCount(), 1);
});
