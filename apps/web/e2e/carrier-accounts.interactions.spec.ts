import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Request } from '@playwright/test';

// FEAT-CAR-02 Slice B (AC-CAR-02-13/14). Controlled transport fixtures: page.route plays the A1
// carrier-account API, so real React effects, DOM events and response decoding run in Chromium.
const ORIGIN = 'http://accounts.test';
const SHOP = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SECRET = 'ghn-secret-token-9f2c';
let script = '';

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Settings from './src/app/settings/carriers/page';
        import { AuthProvider } from './src/context/AuthContext';
        window.mountSettings = () => createRoot(document.getElementById('root'))
          .render(<AuthProvider><Settings /></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

type Reply = { status: number; body: unknown };
interface Api {
  accounts: { id: string; alias: string }[];
  posts: Request[];
  /** Queued replies for POST; when empty the stub commits and returns 202. */
  next: (Reply | 'commit-then-503')[];
  list: Reply[];
  problems: string[];
}
const apis = new WeakMap<Page, Api>();
const meta = { correlation_id: 'corr-car02-b' };
const err = (status: number, code: string, extra = {}): Reply => ({
  status,
  body: { error: { code, message: 'server text never shown', retryable: false, ...extra }, meta },
});
const row = (a: { id: string; alias: string }) => ({
  ...a,
  carrier_code: 'GHN',
  environment: 'sandbox',
  permission_profile: 'OBSERVE',
  scope: { shop_id: SHOP, warehouse_id: null },
  ...{ status: 'TESTING', health: 'UNKNOWN', created_at: '2026-12-02T00:00:00.000Z' },
});

async function mount(page: Page) {
  await page.goto(`${ORIGIN}/settings/carriers`);
  const session = {
    shipde_user: { id: 'u1', role: 'OWNER', full_name: 'Chủ shop' },
    shipde_merchant: { id: SHOP, name: 'Cửa hàng Hoa Mai' },
    shipde_token: 'session-fixture',
  };
  await page.evaluate((items) => {
    for (const [k, v] of Object.entries(items))
      localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
  }, session);
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountSettings: () => void }).mountSettings());
}

test.beforeEach(async ({ page }) => {
  const api: Api = { accounts: [], posts: [], next: [], list: [], problems: [] };
  apis.set(page, api);
  // Runtime guard: page errors, console errors (non-2xx fetch logs aside) and foreign requests.
  page.on('pageerror', (e) => api.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      api.problems.push(`console.error: ${m.text()}`);
  });
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) api.problems.push(`unexpected request: ${r.url()}`);
  });
  page.on('requestfailed', (r) => api.problems.push(`request failed: ${r.url()}`));
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route('**/api/v1/**', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/carrier-catalog/carriers/GHN', (route) =>
    route.fulfill({ json: { data: { code: 'GHN', name: 'Giao Hàng Nhanh', services: [] } } })
  );
  await page.route('**/api/v1/carrier-accounts', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') {
      const reply = api.list.shift();
      return reply
        ? route.fulfill({ status: reply.status, json: reply.body })
        : route.fulfill({
            json: { data: api.accounts.map(row), meta: { ...meta, page: 1, page_size: 50 } },
          });
    }
    api.posts.push(req);
    const reply = api.next.shift();
    if (reply && reply !== 'commit-then-503')
      return route.fulfill({ status: reply.status, json: reply.body });
    const key = req.headers()['idempotency-key'];
    const body = req.postDataJSON();
    if (!api.accounts.some((a) => a.id === key)) api.accounts.push({ id: key, alias: body.alias });
    return reply
      ? route.fulfill({ status: 503, json: err(503, 'SERVICE_UNAVAILABLE').body })
      : route.fulfill({
          status: 202,
          json: { data: { command_id: 'c', resource_id: key, status: 'PENDING' }, meta },
        });
  });
  await mount(page);
});

test.afterEach(async ({ page }) => {
  expect(apis.get(page)!.problems).toEqual([]);
});

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Kết nối tài khoản GHN' });
const connect = (page: Page) => page.getByRole('button', { name: 'Kết nối tài khoản GHN' });

async function fill(page: Page, alias: string) {
  await page.getByLabel('Tên gợi nhớ').fill(alias);
  await page.getByLabel('Thử nghiệm (sandbox)').check();
  await page.getByLabel('Mã cửa hàng GHN (Shop ID)').fill('885123');
  await page.getByLabel('API token GHN').fill(SECRET);
}

async function expectSecretAbsent(page: Page) {
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(stored).not.toContain(SECRET);
  expect(page.url()).not.toContain(SECRET);
}

test('AC-CAR-02-13 connect two, reload, open catalog', async ({ page }) => {
  const api = apis.get(page)!;
  await expect(page.getByTestId('accounts-empty')).toBeVisible();
  await connect(page).click();
  await expect(dialog(page)).toContainText('Toàn cửa hàng: Cửa hàng Hoa Mai');
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(page.getByLabel('Tên gợi nhớ')).toBeFocused();
  await expect(page.getByLabel('API token GHN')).toHaveAttribute('aria-invalid', 'true');
  expect(api.posts).toHaveLength(0);
  for (const alias of ['GHN Kho Hà Nội', 'GHN Kho Sài Gòn']) {
    if (alias.endsWith('Gòn')) await connect(page).click();
    await fill(page, alias);
    await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
    await expect(page.getByTestId('accounts-notice')).toContainText(
      `Đã ghi nhận yêu cầu kết nối "${alias}"`
    );
    await expect(dialog(page)).toHaveCount(0);
    await expect(connect(page)).toBeFocused();
  }
  const sent = api.posts.map((r) => r.postDataJSON());
  expect(sent[0]).toMatchObject({
    carrier_code: 'GHN',
    permission_profile: 'OBSERVE',
    environment: 'sandbox',
  });
  expect(sent[0].scope).toEqual({ shop_id: SHOP, warehouse_id: null });
  expect(new Set(api.posts.map((r) => r.headers()['idempotency-key'])).size).toBe(2);
  await expectSecretAbsent(page);
  await mount(page);
  const list = page.getByTestId('accounts-list');
  await expect(list).toContainText('GHN · GHN Kho Hà Nội');
  await expect(list).toContainText('GHN · GHN Kho Sài Gòn');
  await expect(list).toContainText('Đang chờ kiểm tra kết nối');
  await expect(list).toContainText('Chưa xác minh');
  await connect(page).click();
  await expect(page.getByLabel('API token GHN')).toHaveValue('');
  await page.getByRole('button', { name: 'Xem GHN trong danh mục' }).click();
  await expect(page.getByRole('dialog', { name: /Dịch vụ của Giao Hàng Nhanh/ })).toBeVisible();
  await expect(page.getByTestId('tab-catalog')).toHaveAttribute('aria-pressed', 'true');
  expect(new URL(page.url()).searchParams.get('carrier')).toBe('GHN');
  await page.getByRole('button', { name: 'Đóng danh sách dịch vụ' }).click();
  await page.getByTestId('tab-accounts').click();
  await expect(page.getByTestId('accounts-list')).toBeVisible();
});

test('AC-CAR-02-14 lost ack replays one command', async ({ page }) => {
  const api = apis.get(page)!;
  api.next.push(err(409, 'CARRIER_ACCOUNT_ALIAS_CONFLICT'), 'commit-then-503');
  await connect(page).click();
  await fill(page, 'Trùng tên');
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Tên gợi nhớ đã được dùng');
  await expect(page.getByLabel('Tên gợi nhớ')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Mã cửa hàng GHN (Shop ID)')).toHaveValue('885123');
  await page.getByLabel('Tên gợi nhớ').fill('GHN Kho Đà Nẵng');
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await expect(page.getByRole('alert')).toContainText('corr-car02-b');
  await expect(page.getByRole('alert')).not.toContainText('server text');
  await expect(page.getByLabel('Tên gợi nhớ')).toHaveAttribute('readonly', '');
  await page.getByRole('button', { name: 'Gửi lại yêu cầu' }).click();
  await expect(page.getByTestId('accounts-notice')).toContainText('GHN Kho Đà Nẵng');
  const keys = api.posts.map((r) => r.headers()['idempotency-key']);
  expect(keys[1]).not.toBe(keys[0]);
  expect(keys[2]).toBe(keys[1]);
  expect(api.posts[2].postData()).toBe(api.posts[1].postData());
  await expect(page.getByTestId('accounts-list').getByRole('listitem')).toHaveCount(1);
});

test('AC-CAR-02-14 connect failures and secret', async ({ page }) => {
  const api = apis.get(page)!;
  api.next.push(
    err(400, 'VALIDATION_ERROR', {
      fields: [{ field: 'external_account_ref' }, { field: 'scope.shop_id' }],
    }),
    err(503, 'CARRIER_VERIFICATION_UNAVAILABLE'),
    err(403, 'FORBIDDEN'),
    err(401, 'UNAUTHORIZED')
  );
  await connect(page).click();
  await fill(page, 'GHN Kho Huế');
  const submit = page.getByRole('button', { name: 'Kết nối', exact: true });
  await submit.click();
  await expect(page.getByLabel('Mã cửa hàng GHN (Shop ID)')).toHaveAttribute(
    'aria-invalid',
    'true'
  );
  await expect(page.getByRole('alert')).toContainText('ngoài các trường trên');
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('chưa hoạt động cho môi trường này');
  await expect(page.getByLabel('API token GHN')).toHaveValue(SECRET);
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('không có quyền kết nối');
  await expect(page.getByLabel('API token GHN')).toHaveValue('');
  await expect(page.getByLabel('Tên gợi nhớ')).toHaveValue('GHN Kho Huế');
  await page.getByLabel('API token GHN').fill(SECRET);
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(page.getByRole('link', { name: 'Đăng nhập lại' })).toHaveAttribute('href', '/');
  await page.getByRole('button', { name: 'Huỷ' }).click();
  await expect(connect(page)).toBeFocused();
  await connect(page).click();
  await expect(page.getByLabel('Tên gợi nhớ')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await connect(page).click();
  await page.getByRole('button', { name: 'Đóng' }).click();
  await expect(connect(page)).toBeFocused();
  await expectSecretAbsent(page);
});

test('AC-CAR-02-14 list error, forbidden, expired', async ({ page }) => {
  const api = apis.get(page)!;
  api.list.push(err(500, 'INTERNAL'), err(403, 'FORBIDDEN'), err(401, 'UNAUTHORIZED'));
  await mount(page);
  await expect(page.getByTestId('accounts-error')).toContainText('corr-car02-b');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('accounts-forbidden')).toContainText('không có quyền xem');
  await expect(connect(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Về trang Thông báo' })).toHaveAttribute(
    'href',
    '/settings/notifications'
  );
  await mount(page);
  await expect(page.getByTestId('accounts-expired')).toContainText('Phiên đăng nhập đã hết hạn');
  await page.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
});

test('AC-CAR-02-14 keyboard-only connect on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await mount(page);
  await expect(page.getByTestId('accounts-empty')).toBeVisible();
  await connect(page).focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeVisible();
  // Focus starts on Đóng; the catalog link follows, then the alias input.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Tên gợi nhớ')).toBeFocused();
  await page.keyboard.type('Kho điện thoại');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(page.getByLabel('Thử nghiệm (sandbox)')).toBeChecked();
  await page.keyboard.press('Tab');
  await page.keyboard.type('42');
  await page.keyboard.press('Tab');
  await page.keyboard.type(SECRET);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('accounts-list')).toContainText('Kho điện thoại');
  await expect(connect(page)).toBeFocused();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth
  );
  expect(overflow).toBe(false);
});
