import { expect, test } from '@playwright/test';
import { registerLedgerHarness, serve } from './cod-ledger-harness';
import {
  gatedPagesApp,
  PLATFORM_ME,
  screenCalls,
  signInAsPlatformAdmin,
} from './permission-gate-fixtures';

// FEAT-COM-01 (event audit 08/12, P2): /search has no meaning without a shop. Platform Admin
// sees "Không áp dụng cho quản trị nền tảng" instead of a request that comes back 403.
registerLedgerHarness(gatedPagesApp({ '/search': './src/app/search/page' }));

test('Platform Admin sees "không áp dụng" with no failing request', async ({ page }) => {
  const calls = screenCalls(page, ['/api/v1/me']);
  await signInAsPlatformAdmin(page);
  await serve(page, () => undefined, {
    at: '/search',
    match: /\/api\/v1\/search/,
    me: PLATFORM_ME,
  });
  await expect(page.getByTestId('state-not-applicable')).toContainText(
    'Không áp dụng cho quản trị nền tảng'
  );
  expect(calls).toEqual([]);
});
