import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-COM-02 B1 (AC-COM-02-11). Stubbed transport only: these tests prove that the warehouses
// screen pages, filters and sorts through GET /api/v1/warehouses. Tenant scope, validation and
// totals are covered by the A1 Supertests.
const ORIGIN = 'http://warehouses.test';
const LIST = '/api/v1/warehouses';
const SERVER_TEXT = 'SERVER-ONLY-TEXT';
const id = (n: number) => `22222222-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`;
const warehouse = (n: number, status = 'active') => ({
  id: id(n),
  merchant_id: 'm',
  name: `Kho số ${n}`,
  code: `WH-${n}`,
  status,
  is_default: n === 1,
  contact_name: 'Nguyễn Văn Kho',
  contact_phone: '0901234567',
  contact_email: null,
  address_line: `${n} Nguyễn Trãi`,
  ward: 'Phường 3',
  district: 'Quận 5',
  city: 'Hồ Chí Minh',
  postal_code: null,
  address_json: {},
  use_different_return_address: false,
  operating_hours: null,
  cutoff_time: '16:00',
  schedule_notes: null,
  contacts_json: null,
  printer_paper_size: 'A6',
  printer_dpi: 203,
  printer_name: null,
  printer_auto_print: false,
  printer_config: null,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
});
type Query = Record<string, string>;
/** A well-formed page for the query, out of `total` rows. */
const pageFor = (q: Query, total: number, status = 'active') => {
  const page = Number(q.page);
  const limit = Number(q.limit);
  const first = (page - 1) * limit + 1;
  const count = Math.max(0, Math.min(limit, total - first + 1));
  const data = Array.from({ length: count }, (_, i) => warehouse(first + i, status));
  return { success: true, data, meta: { correlation_id: `corr-${page}`, total, page, limit } };
};

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import WarehousesSettingsPage from './src/app/settings/warehouses/page';
        import { AuthProvider } from './src/context/AuthContext';
        createRoot(document.getElementById('root')).render(
          <AuthProvider><WarehousesSettingsPage /></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': JSON.stringify(ORIGIN),
    },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

const problems = new WeakMap<Page, string[]>();
const allowed = new WeakMap<Page, number[]>();
let listHandler: (route: Route, q: Query) => Promise<void>;
let lists: Query[];
let writes: string[];

const reply = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const failure = (code: string) => ({
  error: { code, message: SERVER_TEXT, retryable: false },
  meta: { correlation_id: `corr-${code}` },
});

test.beforeEach(async ({ page }) => {
  const seen: string[] = [];
  problems.set(page, seen);
  allowed.set(page, []);
  lists = [];
  writes = [];
  listHandler = (route, q) => reply(route, 200, pageFor(q, 45));
  page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      seen.push(`console.error: ${message.text()}`);
    }
  });
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== ORIGIN) seen.push(`unexpected: ${request.url()}`);
  });
  page.on('response', (response) => {
    const ok = allowed.get(page)!.includes(response.status());
    if (response.status() >= 400 && !ok) seen.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === LIST && request.method() === 'GET') {
      const q = Object.fromEntries(url.searchParams);
      lists.push(q);
      return listHandler(route, q);
    }
    writes.push(`${request.method()} ${url.pathname}`);
    return reply(route, 200, { success: true, data: {}, meta: { correlation_id: 'w' } });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'u', role: 'OWNER', permissions: ['iam:shop_config'] })
    );
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const open = (page: Page) => page.addScriptTag({ content: script });
const status = (page: Page) => page.getByTestId('warehouse-page-status');
const allow = (page: Page, ...codes: number[]) => allowed.get(page)!.push(...codes);
const hold = () => {
  const waiting: ((respond: (route: Route) => Promise<void>) => void)[] = [];
  return {
    handler: (route: Route) =>
      new Promise<void>((done) => waiting.push((respond) => void respond(route).then(done))),
    release: (index: number, respond: (route: Route) => Promise<void>) => waiting[index](respond),
    count: () => waiting.length,
  };
};

test('pages through server rows with explicit paging, by mouse and keyboard', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  expect(lists).toEqual([{ page: '1', limit: '20' }]);
  await expect(page.getByTestId(`warehouse-card-${id(1)}`)).toBeVisible();
  await expect(page.getByTestId(`warehouse-card-${id(21)}`)).toHaveCount(0);
  await expect(page.getByTestId('warehouse-page-prev')).toBeDisabled();
  await expect(page.getByTestId('input-search-warehouse')).toHaveCount(0);
  const axe = await new AxeBuilder({ page }).include('[data-testid="warehouse-pager"]').analyze();
  expect(axe.violations).toEqual([]);

  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  await expect(page.getByTestId(`warehouse-card-${id(21)}`)).toBeVisible();
  await page.getByTestId('warehouse-page-next').focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Trang 3/3 · 45 kho');
  await expect(page.getByTestId(`warehouse-card-${id(45)}`)).toBeVisible();
  await expect(page.getByTestId('warehouse-page-next')).toBeDisabled();
  await page.getByTestId('warehouse-page-prev').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  expect(lists.map((q) => q.page)).toEqual(['1', '2', '3', '2']);
});

test('filter, sort and page size each send one request from page 1', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');

  listHandler = (route, q) => reply(route, 200, pageFor(q, 3, 'inactive'));
  await page.getByTestId('filter-status').selectOption('inactive');
  await expect(status(page)).toHaveText('Trang 1/1 · 3 kho');
  await expect(page.getByTestId(`badge-status-warehouse-${id(1)}`)).toBeVisible();
  await page.getByTestId('warehouse-sort').selectOption('-name');
  await expect(page.getByTestId('warehouse-sort')).toBeEnabled();
  await page.getByTestId('warehouse-page-size').selectOption('50');
  await expect(status(page)).toHaveText('Trang 1/1 · 3 kho');
  await expect(page.getByTestId('filter-status').locator('option').first()).toHaveText('Tất cả');
  expect(lists.slice(2)).toEqual([
    { page: '1', limit: '20', status: 'inactive' },
    { page: '1', limit: '20', sort: '-name', status: 'inactive' },
    { page: '1', limit: '50', sort: '-name', status: 'inactive' },
  ]);
});

test('an empty answer shows the empty state with the server total', async ({ page }) => {
  listHandler = (route, q) => reply(route, 200, pageFor(q, 0));
  await open(page);
  await expect(page.getByTestId('warehouse-empty-state')).toBeVisible();
  await expect(status(page)).toHaveText('Trang 1/1 · 0 kho');
  await expect(page.getByTestId('warehouse-page-next')).toBeDisabled();
});

test('an answer to an older request is dropped', async ({ page }) => {
  const held = hold();
  listHandler = (route) => held.handler(route);
  await open(page);
  await expect(page.getByTestId('warehouse-loading-state')).toBeVisible();
  await expect.poll(() => held.count()).toBe(1);
  await page.getByTestId('filter-status').selectOption('inactive');
  await expect.poll(() => held.count()).toBe(2);
  held.release(1, (route) => reply(route, 200, pageFor({ page: '1', limit: '20' }, 2, 'inactive')));
  await expect(status(page)).toHaveText('Trang 1/1 · 2 kho');
  held.release(0, (route) =>
    reply(route, 200, pageFor({ page: '1', limit: '20' }, 45)).catch(() => undefined)
  );
  await expect(status(page)).toHaveText('Trang 1/1 · 2 kho');
  await expect(page.getByTestId(`warehouse-card-${id(3)}`)).toHaveCount(0);
});

test('a failed or malformed answer shows an error with retry and no server text', async ({
  page,
}) => {
  allow(page, 503);
  const answers: ((route: Route, q: Query) => Promise<void>)[] = [
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    // Echoes a different page size than the one requested.
    (route, q) =>
      reply(route, 200, { ...pageFor(q, 45), meta: { total: 45, page: 1, limit: 100 } }),
    (route, q) => reply(route, 200, pageFor(q, 45)),
  ];
  listHandler = (route, q) => answers.shift()!(route, q);
  await open(page);
  const error = page.getByTestId('warehouse-list-error');
  await expect(error).toContainText('Không tải được danh sách kho hàng');
  await expect(error).toContainText('corr-SERVICE_UNAVAILABLE');
  await page.getByTestId('warehouse-list-retry').click();
  await expect(error).toContainText('Danh sách kho hàng không bị thay đổi');
  await page.getByTestId('warehouse-list-retry').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  expect(lists).toHaveLength(3);
});

test('403 shows the forbidden state and stops asking', async ({ page }) => {
  allow(page, 403);
  listHandler = (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await open(page);
  const forbidden = page.getByTestId('warehouse-list-forbidden');
  await expect(forbidden).toContainText('Bạn không có quyền xem danh sách kho hàng');
  await expect(forbidden).toContainText('corr-FORBIDDEN_PERMISSION_REQUIRED');
  await expect(page.getByTestId('warehouse-pager')).toHaveCount(0);
  expect(lists).toHaveLength(1);
});

test('401 asks the user to sign in again', async ({ page }) => {
  allow(page, 401);
  listHandler = (route) => reply(route, 401, '');
  await open(page);
  await expect(page.getByTestId('warehouse-list-error')).toContainText(
    'Phiên đăng nhập đã hết hạn'
  );
  await expect(page.getByRole('link', { name: 'Đăng nhập' })).toHaveAttribute('href', '/');
});

test('a committed change reloads the same page; an emptied page moves to the last one', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  await page.getByTestId(`set-default-warehouse-button-${id(21)}`).click();
  await expect(page.getByTestId('warehouse-success-banner')).toBeVisible();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  expect(writes).toEqual([`POST ${LIST}/${id(21)}/default`]);
  expect(lists.map((q) => q.page)).toEqual(['1', '2', '2']);

  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 3/3 · 45 kho');
  listHandler = (route, q) => reply(route, 200, pageFor(q, 40));
  await page.getByTestId(`deactivate-warehouse-button-${id(41)}`).click();
  await expect(status(page)).toHaveText('Trang 2/2 · 40 kho');
  expect(writes).toEqual([`POST ${LIST}/${id(21)}/default`, `DELETE ${LIST}/${id(41)}`]);
  expect(lists.map((q) => q.page)).toEqual(['1', '2', '2', '3', '3', '2']);
});
