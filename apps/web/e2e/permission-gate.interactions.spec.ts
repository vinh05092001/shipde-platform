import { expect, test } from '@playwright/test';
import { allow, registerLedgerHarness, serve } from './cod-ledger-harness';
import {
  failedRolesSettled,
  gatedPagesApp,
  PLATFORM_ME,
  screenCalls,
  signInAsPlatformAdmin,
} from './permission-gate-fixtures';

// FEAT-SRC-03 (event audit 08/12, P2): /orders/validate needs order:view_create. A role without it,
// or Platform Admin (no shop), gets a clear state instead of a request that comes back 403.
registerLedgerHarness(gatedPagesApp({ '/orders/validate': './src/app/orders/validate/page' }));

const at = '/orders/validate';
const match = /\/api\/v1\/orders\//;

test('an accountant without order:view_create gets the forbidden state and no POST', async ({
  page,
}) => {
  const calls = screenCalls(page);
  await serve(page, () => undefined, {
    at,
    match,
    permissions: ['reconciliation:run_review_audit'],
  });
  await expect(page.getByTestId('state-forbidden')).toContainText('Cần quyền tạo đơn hàng');
  await expect(page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' })).toHaveCount(0);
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
  await expect(page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' })).toBeVisible();
});

test('a permitted role is not denied while /roles fails, and the screen opens after retry', async ({
  page,
}) => {
  allow(page, 500);
  const calls = screenCalls(page);
  const rolesFailed = failedRolesSettled(page);
  await serve(page, () => undefined, {
    at,
    match,
    permissions: ['order:view_create'],
    rolesFailures: 1,
  });
  await expect(page.getByRole('alert')).toContainText('Không thể tải điều hướng');
  await expect(page.getByTestId('state-grants-pending')).toHaveText('Đang kiểm tra quyền…');
  await expect(page.getByTestId('state-forbidden')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' })).toHaveCount(0);
  await rolesFailed;
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' })).toBeVisible();
  await expect(page.getByTestId('state-grants-pending')).toHaveCount(0);
  await expect(page.getByTestId('state-forbidden')).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('with grants known after a /roles retry, a role without the permission is denied', async ({
  page,
}) => {
  allow(page, 500);
  const calls = screenCalls(page);
  const rolesFailed = failedRolesSettled(page);
  await serve(page, () => undefined, {
    at,
    match,
    permissions: ['reconciliation:run_review_audit'],
    rolesFailures: 1,
  });
  await expect(page.getByTestId('state-grants-pending')).toBeVisible();
  await expect(page.getByTestId('state-forbidden')).toHaveCount(0);
  await rolesFailed;
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('state-forbidden')).toContainText('Cần quyền tạo đơn hàng');
  await expect(page.getByTestId('state-grants-pending')).toHaveCount(0);
  expect(calls).toEqual([]);
});

test('a permission granted mid-session opens the screen after "Kiểm tra lại quyền", no reload', async ({
  page,
}) => {
  const calls = screenCalls(page);
  // Same session token throughout; the served role gains order:view_create after the first read.
  const options = { at, match, permissions: ['reconciliation:run_review_audit'] };
  await serve(page, () => undefined, options);
  await expect(page.getByTestId('state-forbidden')).toContainText('Cần quyền tạo đơn hàng');
  await page.evaluate(() => {
    (window as unknown as { gateMarker: string }).gateMarker = 'same-document';
  });
  options.permissions = ['reconciliation:run_review_audit', 'order:view_create'];
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' })).toBeVisible();
  await expect(page.getByTestId('state-forbidden')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { gateMarker?: string }).gateMarker)).toBe(
    'same-document'
  );
  expect(calls).toEqual([]);
});
