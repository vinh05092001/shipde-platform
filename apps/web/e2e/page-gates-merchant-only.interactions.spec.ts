import { expect, test } from '@playwright/test';
import { registerLedgerHarness, serve } from './cod-ledger-harness';
import {
  gatedPagesApp,
  PLATFORM_ME,
  screenCalls,
  signInAsPlatformAdmin,
} from './permission-gate-fixtures';

// FEAT-RBAC-01 (UI QA 10/12 N2, N-5, N-6, W-2, F-3): shop screens whose API refuses the role show the
// denied state (or "không áp dụng" for Platform Admin) up front and send no request.
registerLedgerHarness(
  gatedPagesApp({
    '/returns/scan': './src/app/returns/scan/page',
    '/reconciliation/carrier-statements': './src/app/reconciliation/carrier-statements/page',
    '/support': './src/app/support/page',
    '/support/new': './src/app/support/new/page',
  })
);

const nothing = /\/api\/v1\/(returns|carrier-statements|imports|support|drafts|carrier-accounts)/;

for (const at of ['/returns/scan', '/support', '/support/new']) {
  test(`Platform Admin on ${at} sees "không áp dụng" and sends no request`, async ({ page }) => {
    const calls = screenCalls(page, ['/api/v1/me']);
    await signInAsPlatformAdmin(page);
    await serve(page, () => undefined, { at, match: nothing, me: PLATFORM_ME });
    await expect(page.getByTestId('state-not-applicable')).toContainText(
      'Không áp dụng cho quản trị nền tảng'
    );
    await expect(page.locator('form')).toHaveCount(0);
    expect(calls).toEqual([]);
  });
}

test('an accountant on /returns/scan gets the forbidden state, no scan form and no POST', async ({
  page,
}) => {
  const calls = screenCalls(page);
  await serve(page, () => undefined, {
    at: '/returns/scan',
    match: nothing,
    permissions: ['reconciliation:run_review_audit', 'support:request_read'],
  });
  await expect(page.getByTestId('state-forbidden')).toContainText(
    'Bạn không có quyền quét nhập hàng hoàn'
  );
  await expect(page.locator('form')).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('an OPS member on carrier statements gets the forbidden state, no upload form', async ({
  page,
}) => {
  const calls = screenCalls(page);
  await serve(page, () => undefined, {
    at: '/reconciliation/carrier-statements',
    match: nothing,
    me: { role: 'OPS_CSKH' },
    permissions: ['order:view', 'shipment:create_update', 'support:request_read'],
  });
  await expect(page.getByTestId('state-forbidden')).toContainText(
    'Bạn không có quyền nhập bảng kê hãng'
  );
  await expect(page.getByText('Tải lên kiểm tra')).toHaveCount(0);
  expect(calls).toEqual([]);
});
