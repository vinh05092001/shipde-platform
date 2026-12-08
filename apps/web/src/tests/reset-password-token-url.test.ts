import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import nextConfig from '../../next.config.mjs';
import { stripResetTokenFromAddressBar } from '@/components/auth/reset-token-url';

// Leak-scrape P2-3 (task P1-f): the reset token must not linger in the URL or leak via Referer.

type HeaderRule = { source: string; headers: Array<{ key: string; value: string }> };

test('/reset-password is served with no-referrer and no-store, like /invite/accept', async () => {
  const rules = (await nextConfig.headers()) as HeaderRule[];
  const rule = rules.find((r) => r.source === '/reset-password');
  assert.ok(rule, 'expected a /reset-password header override');
  const map = new Map(rule.headers.map((h) => [h.key, h.value]));
  assert.equal(map.get('Referrer-Policy'), 'no-referrer');
  assert.equal(map.get('Cache-Control'), 'no-store');
});

test('removes the token from the address bar, keeping the path', () => {
  const calls: unknown[][] = [];
  stripResetTokenFromAddressBar({
    history: { replaceState: (...args: unknown[]) => calls.push(args) },
    location: { pathname: '/reset-password', search: '?token=abc123' },
  });
  assert.deepEqual(calls, [[null, '', '/reset-password']]);
});

test('leaves a URL without a token untouched', () => {
  const calls: unknown[][] = [];
  stripResetTokenFromAddressBar({
    history: { replaceState: (...args: unknown[]) => calls.push(args) },
    location: { pathname: '/reset-password', search: '' },
  });
  assert.deepEqual(calls, []);
});
