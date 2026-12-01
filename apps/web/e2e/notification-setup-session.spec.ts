import { expect, test } from '@playwright/test';
import { checkState, fail, installApi, notice, ok, reply, token } from './notification-fixtures';

test('AC-COM-09-09: a setup-only session sees no notices or count, only the way to finish setup', async ({
  page,
}, info) => {
  const setupToken = token('setup');
  const refused = 'Tài khoản cần thiết lập MFA trước khi truy cập';
  // Like the real guard, every API call with a setup-only token is refused.
  const guarded =
    (data: unknown): Parameters<typeof installApi>[1][string] =>
    (route) =>
      route.request().headers().authorization === `Bearer ${setupToken}`
        ? fail(route, 403, refused)
        : ok(route, data);
  const calls = await installApi(page, {
    'GET /me': guarded({ role: 'OWNER', timezone: 'Asia/Ho_Chi_Minh', email_usable: true }),
    'GET /roles': guarded({ roles: [] }),
    'GET /notifications': guarded({ items: [notice(1)], next_cursor: null }),
    'GET /notifications/unread-count': guarded({ unread_count: 1 }),
  });
  await page.route(/\/auth\/login$/, (route) =>
    route.request().method() === 'OPTIONS'
      ? reply(route, 204, {})
      : fail(route, 403, refused, {
          code: 'MFA_ENROLLMENT_REQUIRED',
          setup_token: setupToken,
          expires_in: 600,
        })
  );
  await page.goto('/settings/notifications');
  await page.getByTestId('state-unauthenticated').getByRole('link').click();
  await page.getByPlaceholder('email@cuahang.vn hoặc 09xx.xxx.xxx').fill('setup@example.test');
  await page.getByPlaceholder('••••••••').fill('fixture-password');
  const login = page.waitForResponse(/\/auth\/login$/);
  await page.getByRole('button', { name: 'Đăng Nhập', exact: true }).click();
  await login;
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('shipde_token')))
    .toBe(setupToken);

  // Going back keeps the setup-only token in the app's memory.
  await page.goBack();
  await expect(page).toHaveURL('/settings/notifications');
  await expect(page.getByTestId('state-forbidden')).toContainText(refused);
  await expect(page.getByTestId('notice')).toHaveCount(0);
  await expect(page.getByText('Thông báo mẫu 1')).toHaveCount(0);
  await expect(page.getByTestId('unread-count')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Thiết lập ngay' })).toHaveAttribute(
    'href',
    '/settings/security'
  );
  expect(calls.some((call) => call.key === 'GET /notifications' && call.token === setupToken)).toBe(
    true
  );
  await checkState(page, info, 'center-setup-only');

  // Without a saved user, a reload is signed out and makes no notification request.
  calls.length = 0;
  await page.reload();
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(calls.filter((call) => call.key.includes('/notifications'))).toEqual([]);
});
