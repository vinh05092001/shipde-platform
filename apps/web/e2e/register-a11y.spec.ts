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
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng ký cửa hàng');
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
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Xác thực tài khoản');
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

test('registration accepts both contacts and offers a sign-in link in both steps', async ({
  page,
}) => {
  const submitted = { email: 'shop@example.test', phone: '0912345678' };
  await page.route('**/auth/register', async (route) => {
    expect(route.request().postDataJSON()).toMatchObject(submitted);
    await route.fulfill({
      status: 201,
      json: { data: { status: 'PENDING_VERIFICATION', ...submitted } },
    });
  });
  await page.goto('/register');
  const signIn = page.getByRole('link', { name: 'Đăng nhập', exact: true });
  await expect(signIn).toBeVisible();
  await page.locator('#register-merchant-name').fill('Cửa hàng mẫu');
  await page.locator('#register-full-name').fill('Người dùng mẫu');
  await page.locator('#register-email').fill(submitted.email);
  await page.locator('#register-phone').fill(submitted.phone);
  await page.locator('#register-password').fill('Fixture!123abc');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Tạo cửa hàng' }).click();
  await expect(
    page.getByText('Kiểm tra email và tin nhắn để xem hướng dẫn tiếp theo.')
  ).toBeVisible();
  await expect(signIn).toBeVisible();
  await signIn.click();
  await expect(page.getByRole('heading', { name: 'Đăng nhập', exact: true })).toBeVisible();
});

test('registration fits a 390px viewport and keeps phone activation and sign-in available', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const phone = '0912345678';
  await page.route('**/auth/register', async (route) => {
    const payload = route.request().postDataJSON();
    expect(payload).toMatchObject({ phone, terms_accepted: true });
    expect(payload.email).toBeUndefined();
    await route.fulfill({
      status: 201,
      json: { data: { status: 'PENDING_VERIFICATION', phone } },
    });
  });
  await page.route('**/auth/verify-phone', async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ phone, otp: '123456' });
    await route.fulfill({ json: { data: {} } });
  });
  const expectScreen = async (title: string, primary: string) => {
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(main.locator('.page-header-icon')).toBeVisible();
    await expect(main.locator('[data-slot="card"]')).toHaveCount(1);
    await expect(main.getByRole('button', { name: primary, exact: true })).toBeVisible();
    await expect(main.locator('.btn-primary')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  };

  await page.goto('/register');
  await expectScreen('Đăng ký cửa hàng', 'Tạo cửa hàng');
  await page.getByLabel('Tên cửa hàng').fill('Cửa hàng mẫu');
  await page.getByLabel('Họ tên').fill('Người dùng mẫu');
  await page.getByLabel('Số điện thoại').fill(phone);
  await page.getByLabel('Mật khẩu').fill('Fixture!123abc');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Tạo cửa hàng', exact: true }).click();
  await expectScreen('Xác thực tài khoản', 'Xác nhận mã');
  await expect(page.getByRole('status')).toContainText('0912****678');
  await expect(page.getByRole('button', { name: /Gửi lại sau/ })).toBeDisabled();

  const code = page.getByRole('textbox', { name: 'Mã xác thực' });
  await expect(code).toBeFocused();
  await code.fill('123456');
  await page.getByRole('button', { name: 'Xác nhận mã', exact: true }).click();
  await expectScreen('Đã kích hoạt', 'Đăng nhập');
  await expect(page.getByRole('status')).toHaveText('Cửa hàng đã sẵn sàng. Đăng nhập để bắt đầu.');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập');
});

test('registration presents rate limits as an alert and keeps the form available', async ({
  page,
}) => {
  const message = 'Đợi một phút trước khi thử lại.';
  await page.route('**/auth/register', (route) =>
    route.fulfill({
      status: 429,
      json: { error: { code: 'RATE_LIMITED', message } },
    })
  );
  await page.goto('/register');
  await page.getByLabel('Tên cửa hàng').fill('Cửa hàng mẫu');
  await page.getByLabel('Họ tên').fill('Người dùng mẫu');
  await page.getByLabel('Email').fill('shop@example.test');
  await page.getByLabel('Mật khẩu').fill('Fixture!123abc');
  await page.getByRole('checkbox').check();
  const submit = page.getByRole('button', { name: 'Tạo cửa hàng', exact: true });
  await submit.click();
  const alert = page.getByRole('main').getByRole('alert');
  await expect(alert.getByRole('heading')).toHaveText('Tạm thời chưa thể đăng ký');
  await expect(alert).toContainText(message);
  await expect(page.getByLabel('Email')).toHaveValue('shop@example.test');
  await expect(submit).toBeEnabled();
});
