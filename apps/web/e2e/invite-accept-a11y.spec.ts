import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('invite requirements and login have readable contrast and the error can be dismissed by name', async ({
  page,
}) => {
  await page.route('**/api/v1/invitations/verify', (route) =>
    route.fulfill({
      json: {
        data: { valid: true, tenant_name: 'Cửa hàng mẫu', role: 'WAREHOUSE', identifier: 't***' },
      },
    })
  );
  await page.route('**/api/v1/invitations/accept', (route) =>
    route.fulfill({ status: 500, json: { error: { message: 'Vui lòng thử lại.' } } })
  );
  await page.goto('/invite/accept#token=local-fixture');
  await expect(page.getByText('Tối thiểu 8 ký tự', { exact: false })).toBeVisible();
  const contrast = () => new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  expect
    .soft(
      (await contrast()).violations.map((rule) => rule.id),
      'invite form'
    )
    .toEqual([]);

  const credential = `Local!${crypto.randomUUID()}0`;
  await page.locator('#accept-name').fill('Người dùng mẫu');
  await page.locator('#accept-password').fill(credential);
  await page.locator('#accept-password-confirm').fill(credential);
  const activate = page.getByRole('button', { name: 'Kích Hoạt Tài Khoản & Bắt Đầu' });
  await activate.click();
  await expect(page.getByText('Vui lòng thử lại.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Đóng thông báo lỗi', exact: true }).click();
  await expect(page.getByText('Vui lòng thử lại.', { exact: true })).toHaveCount(0);

  await page.route('**/api/v1/invitations/accept', (route) =>
    route.fulfill({ json: { data: { status: 'ACTIVE' } } })
  );
  await activate.click();
  await expect(page.getByRole('link', { name: 'Đăng Nhập Ngay' })).toBeVisible();
  expect(
    (await contrast()).violations.map((rule) => rule.id),
    'activation success'
  ).toEqual([]);
});
