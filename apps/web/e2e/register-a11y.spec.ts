import { expect, test } from '@playwright/test';

test('registration focuses terms and the first server error, then links verification errors', async ({
  page,
}) => {
  let registrationAttempts = 0;
  await page.route('**/auth/register', async (route) => {
    registrationAttempts += 1;
    if (registrationAttempts === 1) {
      await route.fulfill({
        status: 400,
        json: {
          error: {
            fields: [
              { field: 'email', message: 'Hãy kiểm tra email.' },
              { field: 'merchant_name', message: 'Hãy kiểm tra tên cửa hàng.' },
            ],
          },
        },
      });
      return;
    }
    await route.fulfill({ json: { data: { email: 'shop@example.test' } } });
  });
  await page.route('**/auth/verify-email', (route) =>
    route.fulfill({ status: 400, json: { error: { message: 'Mã xác thực không đúng.' } } })
  );

  await page.goto('/register');
  const shopName = page.locator('#register-merchant-name');
  await shopName.fill('Cửa hàng mẫu');
  await page.locator('#register-full-name').fill('Người dùng mẫu');
  await page.locator('#register-email').fill('shop@example.test');
  await page.locator('#register-password').fill('Fixture!123abc');
  const terms = page.getByRole('checkbox');
  const submit = page.getByRole('button', { name: 'Tạo cửa hàng' });
  await submit.click();
  await expect(terms).toHaveAccessibleDescription('Đánh dấu đồng ý điều khoản để tiếp tục.');
  await expect.soft(terms).toBeFocused();
  expect(registrationAttempts).toBe(0);

  await terms.check();
  await submit.click();
  await expect(shopName).toHaveAccessibleDescription('Hãy kiểm tra tên cửa hàng.');
  await expect.soft(shopName).toBeFocused();

  await shopName.fill('Cửa hàng đã sửa');
  await submit.click();
  const code = page.getByRole('textbox', { name: 'Mã xác thực' });
  await code.fill('fixture-code');
  await page.getByRole('button', { name: 'Xác nhận mã' }).click();
  await expect(page.getByText('Mã xác thực không đúng.')).toBeVisible();
  await expect
    .soft(page.getByRole('alert').filter({ hasText: 'Mã xác thực không đúng.' }))
    .toBeVisible();
  await expect.soft(code).toHaveAttribute('aria-invalid', 'true');
  await expect.soft(code).toHaveAccessibleDescription('Mã xác thực không đúng.');
  await expect.soft(code).toBeFocused();
});
