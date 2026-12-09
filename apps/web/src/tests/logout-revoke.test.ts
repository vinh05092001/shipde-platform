import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthProvider, useAuth } from '@/context/AuthContext';

test('a 401 clears local authentication without requesting sessions', async () => {
  let getMfaStatus!: ReturnType<typeof useAuth>['getMfaStatus'];
  function Consumer() {
    getMfaStatus = useAuth().getMfaStatus;
    return null;
  }
  renderToStaticMarkup(createElement(AuthProvider, null, createElement(Consumer)));

  const stored = new Map([
    ['shipde_token', 'expired-fixture'],
    ['shipde_user', 'user-fixture'],
    ['shipde_merchant', 'merchant-fixture'],
  ]);
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    removeItem: (key: string) => stored.delete(key),
  };
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  Object.assign(globalThis, { localStorage, window: { localStorage } });
  try {
    globalThis.fetch = (async (url, init) => {
      requests.push(`${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`);
      return Response.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Expired' } },
        { status: 401 }
      );
    }) as typeof fetch;

    assert.deepEqual(await getMfaStatus(), { success: false, error: 'Expired' });
    assert.deepEqual(requests, ['GET /auth/mfa/status']);
    assert.equal(stored.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
