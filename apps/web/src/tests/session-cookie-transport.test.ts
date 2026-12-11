import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BROWSER_API,
  LEGACY_BEARER_KEY,
  SESSION_REFERENCE_KEY,
  isBrowserSessionStorageKey,
  purgeUnusableLegacyBearer,
  readBrowserSession,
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
  const setup = token('setup');
  assert.equal(storeBrowserSession(writer, setup, {}, null), null);
  assert.equal(storage.get(LEGACY_BEARER_KEY), 'legacy-fixture');
  const reference = storeBrowserSession(writer, bearer, { name: 'Test' }, { id: 'shop' });
  assert.equal(reference, `cookie-session.${SID}.${EXP}`);
  assert.equal(storage.get(SESSION_REFERENCE_KEY), reference);
  assert.equal(storage.get('shipde_token'), undefined);
  assert.ok([...storage.values()].every((value) => !value.includes(bearer)));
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

test('existing bearer-only sessions restore without writing a token or sending a binding', async (t) => {
  const legacy = token();
  const storage = new Map([[LEGACY_BEARER_KEY, legacy]]);
  const reader = { getItem: (key: string) => storage.get(key) ?? null };
  const active = readBrowserSession(reader);
  assert.equal(active, legacy);
  const calls = t.mock.method(globalThis, 'fetch', async () => new Response());
  await sessionFetch(`${BROWSER_API}/api/v1/me`, {
    headers: { Authorization: `Bearer ${active}` },
  });
  assert.equal(calls.mock.callCount(), 1);
  const [, options] = calls.mock.calls[0].arguments as unknown as [string, RequestInit];
  const headers = new Headers(options.headers);
  assert.equal(headers.get('Authorization'), `Bearer ${legacy}`);
  assert.equal(headers.has('X-ShipDe-Session'), false);
  assert.equal(storage.has(SESSION_REFERENCE_KEY), false);
  storage.set(SESSION_REFERENCE_KEY, `cookie-session.${SID}.${EXP}`);
  assert.equal(readBrowserSession(reader), `cookie-session.${SID}.${EXP}`);
  storage.set(SESSION_REFERENCE_KEY, `cookie-session.${SID}.1`);
  const expired = await sessionFetch(`${BROWSER_API}/api/v1/me`, {
    headers: { Authorization: `Bearer ${readBrowserSession(reader)}` },
  });
  assert.equal(expired.status, 401);
  assert.equal(calls.mock.callCount(), 1);
  assert.ok(isBrowserSessionStorageKey(LEGACY_BEARER_KEY));
  assert.ok(isBrowserSessionStorageKey(SESSION_REFERENCE_KEY));
  assert.ok(isBrowserSessionStorageKey(null));
  assert.equal(isBrowserSessionStorageKey('shipde_user'), false);
});

test('hydration removes expired full and persisted setup tokens but preserves live legacy sessions', () => {
  const legacy = new Map<string, string>();
  const storage = {
    getItem: (key: string) => legacy.get(key) ?? null,
    removeItem: legacy.delete.bind(legacy),
  };
  const expired = `v1.${btoa(JSON.stringify({ sid: SID, exp: 1 }))}.test-only`;
  for (const value of [expired, token('setup')]) {
    legacy.set(LEGACY_BEARER_KEY, value);
    purgeUnusableLegacyBearer(storage);
    assert.equal(readBrowserSession(storage), null);
    assert.equal(legacy.has(LEGACY_BEARER_KEY), false);
  }
  legacy.set(LEGACY_BEARER_KEY, token());
  purgeUnusableLegacyBearer(storage);
  assert.equal(readBrowserSession(storage), token());
});
