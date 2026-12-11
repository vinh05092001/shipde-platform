import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadAuthorAccess } from '@/features/claim-policies/create-draft-api';
import { APPROVE_PERMISSION } from '@/features/settlement-policies/review-rules';

// FEAT-SET-01 Slice B1 (D16): the claim tab's permission check takes the code to look for; its
// default stays the author permission, so the claim tab is unchanged.
const storage = new Map<string, string>([
  ['shipde_session_ref', 'session-token'],
  ['shipde_merchant', JSON.stringify({ id: 'shop-a' })],
]);
const events = new EventTarget();
Object.assign(globalThis, {
  window: {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: () => {} },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  },
});
const OWNER = { token: 'session-token', merchantId: 'shop-a' };

function serveRole(...codes: string[]) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.endsWith('/api/v1/me')
      ? { data: { role: 'ACCOUNTANT', custom_role_id: null } }
      : {
          data: {
            roles: [
              {
                id: 'r1',
                code: 'ACCOUNTANT',
                is_system: true,
                permissions: codes.map((code) => ({ code })),
              },
            ],
          },
        };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
}

test('AC-SET-01-18: approve access is resolved from the role, author access stays the default', async () => {
  serveRole(APPROVE_PERMISSION);
  const signal = new AbortController().signal;
  assert.deepEqual(await loadAuthorAccess(OWNER, signal, APPROVE_PERMISSION), {
    access: 'allowed',
  });
  assert.deepEqual(await loadAuthorAccess(OWNER, signal), { access: 'denied' });
  serveRole('reconciliation:author_rate_policy');
  assert.deepEqual(await loadAuthorAccess(OWNER, signal), { access: 'allowed' });
  assert.deepEqual(await loadAuthorAccess(OWNER, signal, APPROVE_PERMISSION), { access: 'denied' });
});
