import { expect, test } from '@playwright/test';
import { checkState, fail, installApi, notice, ok, reply, token } from './notification-fixtures';

test('AC-COM-09-09: a setup-only session sees no notices or count, only the way to finish setup', async ({
  page,
}, info) => {
  const setupToken = token('setup');
  const refused = 'Tài khoản cần thiết lập MFA trước khi truy cập';
  // A setup credential belongs only to the MFA flow; the center must not send it.
  const calls = await installApi(page, {
    'GET /notifications': (route) => ok(route, { items: [notice(1)], next_cursor: null }),
    'GET /notifications/unread-count': (route) => ok(route, { unread_count: 1 }),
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
  const login = page.waitForResponse(
    (response) => response.request().method() === 'POST' && /\/auth\/login$/.test(response.url())
  );
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  expect((await login).status()).toBe(403);
  await expect(page.getByTestId('mfa-enrollment-notice')).toBeVisible();
  const expectNoSavedCredentials = async () => {
    const stored = await page.evaluate(() => ({ ...localStorage, ...sessionStorage }));
    expect(stored.shipde_token).toBeUndefined();
    expect(stored.shipde_session_ref).toBeUndefined();
    expect(Object.values(stored)).not.toContain(setupToken);
  };
  await expectNoSavedCredentials();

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
  expect(calls).toEqual([]);
  await expectNoSavedCredentials();
  await checkState(page, info, 'center-setup-only');

  // Without a saved user, a reload is signed out and makes no notification request.
  calls.length = 0;
  await page.reload();
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(calls).toEqual([]);
  await expectNoSavedCredentials();
});
