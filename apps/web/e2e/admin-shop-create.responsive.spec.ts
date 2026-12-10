import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

const createPath = '/admin/shops/new';
const shop = 'Cửa hàng thử nghiệm';
const email = 'owner@example.test';

// Axe must measure settled colours, not the success card's entrance fade.
test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

async function openCreate(page: Page, baseURL: string, role: 'PLATFORM_ADMIN' | 'OWNER') {
  const origin = new URL(baseURL).origin;
  expect(new URL(origin).hostname).toBe('127.0.0.1');
  const user = { id: 'fixture-operator', full_name: 'Người dùng thử', role };
  const problems: string[] = [];
  const posts: unknown[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  await page.addInitScript((user) => {
    localStorage.setItem('shipde_token', 'fixture-session-' + user.role);
    localStorage.setItem('shipde_user', JSON.stringify(user));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'fixture-merchant' }));
  }, user);

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (request.method() === 'GET') {
      if (url.origin === 'https://fonts.googleapis.com' && path === '/css2') {
        return route.fulfill({ contentType: 'text/css', body: '' });
      }
      if (url.origin === origin && path === '/favicon.ico') return route.fulfill({ status: 204 });
      if (
        url.origin === origin &&
        (path === createPath ||
          path.startsWith('/_next/static/') ||
          (request.headers().rsc === '1' && ['/', '/admin/shops'].includes(path)))
      )
        return route.continue();
    }
    if (path === '/api/v1/me' || path === '/api/v1/roles') {
      const headers = {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET',
        'access-control-allow-headers': 'authorization',
      };
      if (request.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
      if (request.method() === 'GET') {
        const data = path === '/api/v1/me' ? user : { roles: [] };
        return route.fulfill({ headers, json: { data } });
      }
    }
    if (url.origin === origin && path === '/api/admin/shops' && request.method() === 'POST') {
      posts.push(request.postDataJSON());
      return route.fulfill({
        status: 201,
        json: {
          success: true,
          data: {
            merchant: { name: shop, code: 'SHOP-FIXTURE', status: 'active' },
            user: { full_name: shop, email },
            password_is_temporary: true,
          },
        },
      });
    }
    problems.push(`Unexpected ${request.method()} ${path}`);
    return route.abort();
  });
  await page.goto(createPath);
  // The signed-out route also shows a denial. Require the authenticated shell in both cases.
  await expect(page.getByTestId('account-menu-trigger')).toContainText(user.full_name);
  return { posts, problems };
}

async function audit(page: Page, state: string) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .options({ preload: { assets: ['media'] } })
    .analyze();
  expect(
    result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((n) => n.target) })),
    state
  ).toEqual([]);
}

async function capture(page: Page, info: TestInfo, state: string) {
  for (const surface of [page.locator('html'), page.getByRole('main')]) {
    expect(await surface.evaluate((el) => el.scrollWidth - el.clientWidth), state).toBe(0);
  }
  const name = `${state}-${page.viewportSize()!.width}`;
  const path = info.outputPath(name + '.png');
  await page.screenshot({ path, fullPage: true });
  await info.attach(name, { path, contentType: 'image/png' });
  await audit(page, state);
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`operator corrects and submits by keyboard at ${viewport.width}px`, async ({
    page,
    baseURL,
  }, info) => {
    await page.setViewportSize(viewport);
    const { posts, problems } = await openCreate(page, baseURL!, 'PLATFORM_ADMIN');
    const name = page.getByRole('textbox', { name: /^Tên cửa hàng$/i });
    const contact = page.getByRole('textbox', { name: 'Email liên hệ' });
    const submit = page.getByRole('button', { name: 'Tạo cửa hàng', exact: true });
    await expect(name).toBeVisible();
    await capture(page, info, 'form');

    // Start at the route's back link, then use the form's natural tab order.
    await page.getByRole('link', { name: 'Danh sách cửa hàng', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect(name).toBeFocused();
    await page.keyboard.insertText(shop);
    for (const field of [
      page.getByLabel('Tên chủ cửa hàng'),
      contact,
      page.getByLabel('Số điện thoại'),
      page.getByLabel(/Mật khẩu khởi tạo/),
      page.getByRole('link', { name: 'Hủy', exact: true }),
      submit,
    ]) {
      await page.keyboard.press('Tab');
      await expect(field).toBeFocused();
    }
    await expect(submit).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Enter');
    await expect(page.locator('#shop-email-error')).toBeVisible();
    await expect(contact).toHaveAccessibleDescription(
      'Phải cung cấp ít nhất email hoặc số điện thoại'
    );
    await expect(name).toHaveValue(shop);
    expect(posts).toEqual([]);
    await capture(page, info, 'validation');

    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+Tab');
    await expect(contact).toBeFocused();
    await page.keyboard.insertText(email);
    await page.keyboard.press('Enter');
    const success = page.getByTestId('state-success');
    await expect(success).toContainText(shop);
    await expect(success).toContainText('SHOP-FIXTURE');
    expect(posts).toEqual([{ merchant_name: shop, full_name: shop, email }]);
    await capture(page, info, 'success');
    expect(problems).toEqual([]);
  });
}

test('tenant owner sees the denial without a create action', async ({ page, baseURL }) => {
  const { posts, problems } = await openCreate(page, baseURL!, 'OWNER');
  await expect(page.getByRole('heading', { name: 'Không có quyền truy cập' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Đăng nhập', exact: true })).toHaveAttribute(
    'href',
    '/'
  );
  await expect(page.getByRole('button', { name: 'Tạo cửa hàng' })).toHaveCount(0);
  await audit(page, 'tenant denial');
  expect(posts).toEqual([]);
  expect(problems).toEqual([]);
});

test('duplicate contact shows local guidance and keeps the form editable', async ({
  page,
  baseURL,
}) => {
  await openCreate(page, baseURL!, 'PLATFORM_ADMIN');
  await page.route('**/api/admin/shops', (route) =>
    route.fulfill({
      status: 400,
      json: {
        error: {
          code: 'VALIDATION_ERROR',
          fields: [{ field: 'email', code: 'DUPLICATE', message: 'internal field detail' }],
        },
      },
    })
  );
  await page.getByRole('textbox', { name: 'Tên cửa hàng', exact: true }).fill(shop);
  const contact = page.getByLabel('Email liên hệ');
  await contact.fill(email);
  await page.getByRole('button', { name: 'Tạo cửa hàng' }).click();
  await expect(contact).toHaveAccessibleDescription('Email đã được sử dụng.');
  await expect(contact).toBeEditable();
  await expect(page.getByRole('main')).not.toContainText('internal field detail');
  await expect(page.getByTestId('state-success')).toHaveCount(0);
});
