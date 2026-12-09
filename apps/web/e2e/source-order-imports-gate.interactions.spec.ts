import { expect, test } from '@playwright/test';
import { registerLedgerHarness, serve } from './cod-ledger-harness';
import {
  gatedPagesApp,
  PLATFORM_ME,
  screenCalls,
  signInAsPlatformAdmin,
} from './permission-gate-fixtures';

// FEAT-IMP-03 (event audit 08/12, P2): /orders/source-imports needs order:view_create. A role
// without it, or Platform Admin (no shop), gets a clear state instead of a request that comes back
// 403.
registerLedgerHarness(
  gatedPagesApp({ '/orders/source-imports': './src/app/orders/source-imports/page' })
);

const at = '/orders/source-imports';
const match = /\/api\/v1\/imports\//;

test('an accountant without order:view_create gets the forbidden state and no request', async ({
  page,
}) => {
  const calls = screenCalls(page);
  await serve(page, () => undefined, {
    at,
    match,
    permissions: ['reconciliation:run_review_audit'],
  });
  await expect(page.getByTestId('state-forbidden')).toContainText('Cần quyền tạo đơn hàng');
  expect(calls).toEqual([]);
});

test('Platform Admin sees "không áp dụng" with a link to /admin and no request', async ({
  page,
}) => {
  const calls = screenCalls(page, ['/api/v1/me']);
  await signInAsPlatformAdmin(page);
  await serve(page, () => undefined, { at, match, me: PLATFORM_ME });
  await expect(page.getByTestId('state-not-applicable')).toContainText(
    'Không áp dụng cho quản trị nền tảng'
  );
  await expect(page.getByRole('link', { name: 'Về trang quản trị' })).toHaveAttribute(
    'href',
    '/admin'
  );
  expect(calls).toEqual([]);
});

test('still opens for a role with order:view_create', async ({ page }) => {
  await serve(page, () => undefined, { at, match, permissions: ['order:view_create'] });
  await expect(page.getByRole('heading', { name: 'Tệp đơn hàng' })).toBeVisible();
  await expect(page.getByTestId('state-forbidden')).toHaveCount(0);
});
