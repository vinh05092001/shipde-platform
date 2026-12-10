import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-SHP-08 Slice B (AC-SHP-08-06). The real /shipments page runs in the browser inside its auth
// provider and the shell's permitted targets; GET /api/v1/shipments and /api/v1/warehouses answer
// through page.route, so no app server is used. Scope, cursor binding and masking are proven by
// the A1 unit and Supertest suites; these tests prove the screen's requests and states.
const ORIGIN = 'http://shipments.test';
const SCREEN = '/shipments';
const TOKEN = 'shipment-list-session';
const SERVER_TEXT = 'unsafe backend diagnostic';
const WH_A = '3b0c2a5e-1111-4222-8333-00000000000a';
const WH_B = '3b0c2a5e-1111-4222-8333-00000000000b';
const WH_GONE = '9d9d9d9d-1111-4222-8333-000000000099';

const id = (n: number) => `6f1c1b1e-1111-4222-8333-${String(n).padStart(12, '0')}`;
const item = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  tracking_code: `GHN00${n}VN`,
  carrier_code: 'GHN',
  status: 'IN_TRANSIT',
  order_code: `DH-${n}`,
  recipient_name: 'N*** V*** A***',
  cod_amount: 1250000,
  warehouse_id: WH_A,
  created_at: '2026-12-09T17:30:00.123456Z',
  ...over,
});
const list = (items: unknown[], next: string | null, correlation = 'list-1') => ({
  json: { data: { items, next_cursor: next }, meta: { correlation_id: correlation, limit: 20 } },
});
const failure = (status: number, correlation: string, fields?: unknown[]) => ({
  status,
  json: {
    error: { code: 'X', message: SERVER_TEXT, retryable: false, ...(fields ? { fields } : {}) },
    meta: { correlation_id: correlation },
  },
});
const WAREHOUSES = {
  json: {
    success: true,
    data: [
      { id: WH_A, code: 'KHO-A', name: 'Kho Hà Nội', merchant_id: 'm1' },
      { id: WH_B, code: 'KHO-B', name: 'Kho Sài Gòn', merchant_id: 'm1' },
    ],
    meta: { correlation_id: 'wh-1' },
  },
};

type Query = Record<string, string>;
let script = '';
let styles = '';
let queries: Query[] = [];
let handler: (route: Route, q: Query) => unknown = (route) => route.fulfill(list([item(1)], null));
let warehouses: (route: Route) => unknown = (route) => route.fulfill(WAREHOUSES);
const problems = new WeakMap<Page, { list: string[]; allowed: number[] }>();
const allow = (page: Page, ...codes: number[]) => problems.get(page)!.allowed.push(...codes);

async function bundle(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const out = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/shipments/page';
        import { ShellTargets } from './src/components/shell/AppShell';
        import { getNavigation } from './src/components/shell/navigation';
        import { AuthProvider } from './src/context/AuthContext';
        const perms = JSON.parse(localStorage.getItem('test_perms') || '[]');
        createRoot(document.getElementById('root')).render(
          <AuthProvider><ShellTargets.Provider value={getNavigation(perms)}><Page /></ShellTargets.Provider></AuthProvider>
        );`,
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
  // The app stylesheet (Tailwind + globals.css tokens) without the external font import, so the
  // 390px layout is the real one.
  const tailwind = require('@tailwindcss/postcss');
  const postcss = require(
    createRequire(require.resolve('@tailwindcss/postcss')).resolve('postcss')
  );
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);\n/m, '');
  styles = (await postcss([tailwind({ base: process.cwd() })]).process(source, { from })).css;
  return out.outputFiles[0].text as string;
}

async function open(page: Page, path = SCREEN, perms = ['shipment:track_exceptions']) {
  await page.evaluate(
    ([url, granted]) => {
      localStorage.setItem('test_perms', granted);
      window.history.replaceState(null, '', url);
    },
    [path, JSON.stringify(perms)] as const
  );
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: script });
}

test.beforeAll(async () => {
  script = await bundle();
});

test.beforeEach(async ({ page }) => {
  const state = { list: [] as string[], allowed: [] as number[] };
  problems.set(page, state);
  queries = [];
  handler = (route) => route.fulfill(list([item(1)], null));
  warehouses = (route) => route.fulfill(WAREHOUSES);
  page.on('pageerror', (error) => state.list.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource'))
      state.list.push(`console.error: ${message.text()}`);
  });
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== ORIGIN)
      state.list.push(`unexpected request: ${url.href}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !state.allowed.includes(response.status()))
      state.list.push(`unexpected HTTP ${response.status()}: ${response.url()}`);
  });
  for (const path of ['/', SCREEN]) {
    await page.route(`${ORIGIN}${path}`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    );
  }
  await page.route(`${ORIGIN}/api/v1/**`, (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'GET' && url.pathname === '/api/v1/warehouses')
      return warehouses(route);
    if (url.pathname !== '/api/v1/shipments' || route.request().method() !== 'GET') {
      state.list.push(`unexpected API call: ${route.request().method()} ${url.pathname}`);
      return route.abort();
    }
    const q = Object.fromEntries(url.searchParams);
    queries.push(q);
    return handler(route, q);
  });
  await page.goto(`${ORIGIN}${SCREEN}`);
  await page.evaluate((token) => {
    localStorage.setItem('shipde_token', token);
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', role: 'OWNER' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop mẫu' }));
  }, TOKEN);
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)!.list).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const rangePicker = (page: Page) => page.getByTestId('shipment-filter-createdFrom');
const day = (page: Page, date: string) => page.locator(`button[data-day="${date}"]`);

const row = (page: Page, n: number) => page.getByTestId(`shipment-row-${id(n)}`);

test('lists shipments with Vietnamese labels, links, VND and Vietnam time', async ({ page }) => {
  let auth = '';
  handler = (route) => {
    auth = route.request().headers()['authorization'] ?? '';
    return route.fulfill(
      list(
        [
          item(1),
          item(2, {
            carrier_code: 'VIETTEL_POST',
            status: 'DELIVERED',
            order_code: '',
            cod_amount: 0,
            warehouse_id: WH_GONE,
          }),
          item(3, { carrier_code: 'JT', status: 'RETURNED', warehouse_id: null }),
        ],
        null
      )
    );
  };
  await open(page);
  await expect(row(page, 1)).toBeVisible();
  expect(auth).toBe(`Bearer ${TOKEN}`);
  expect(queries).toEqual([{ limit: '20' }]);
  await expect(page.getByRole('heading', { name: 'Danh sách vận đơn' })).toBeVisible();
  const r1 = row(page, 1);
  await expect(r1.getByRole('link', { name: 'GHN001VN' })).toHaveAttribute(
    'href',
    '/tracking/GHN001VN'
  );
  await expect(r1).toContainText('Đang vận chuyển');
  await expect(r1).toContainText('DH-1');
  await expect(r1).toContainText('N*** V*** A***');
  await expect(r1).toContainText('1.250.000 ₫');
  // 17:30 UTC on 9 December is 00:30 on 10 December in Vietnam.
  await expect(r1).toContainText('00:30 10/12/2026');
  await expect(r1).toContainText('Kho Hà Nội');
  // No order id in the API: the order code is text, never a link.
  await expect(r1.getByRole('link')).toHaveCount(1);
  await expect(row(page, 2)).toContainText('Viettel Post');
  await expect(row(page, 2)).toContainText('Đã giao');
  await expect(row(page, 2)).toContainText('0 ₫');
  await expect(row(page, 2)).toContainText('Chưa rõ tên kho');
  await expect(row(page, 2)).not.toContainText(WH_GONE.slice(0, 8));
  await expect(row(page, 3)).toContainText('J&T Express');
  await expect(row(page, 3)).toContainText('Đã hoàn');
  await expect(page.getByTestId('shipment-list-load-more')).toHaveCount(0);
  await expect(page.getByText('list-1', { exact: true })).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText('list-1', { exact: true })).toBeVisible();
  const axe = await new AxeBuilder({ page }).include('main').analyze();
  expect(axe.violations).toEqual([]);
});

test('filters apply on change, go to the API and the address; bad values stay in the browser', async ({
  page,
}) => {
  handler = (route, q) => route.fulfill(q.q === 'none' ? list([], null) : list([item(1)], null));
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
  await open(page, `${SCREEN}?period=7d`);
  await expect(row(page, 1)).toBeVisible();
  // Chips name their filter too ("Bỏ lọc Trạng thái: …"), so fields are found by exact label.
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const search = field('Tìm mã vận đơn hoặc mã đơn');

  // FEAT-COM-11 FilterBar: no "Lọc" step. Search commits on Enter; dates sit behind "Thêm bộ lọc".
  await search.fill('ab');
  await search.press('Enter');
  await expect(search).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Nhập từ 3 đến 64 ký tự.')).toBeVisible();
  await page.getByTestId('shipment-filter-more').click();
  await expect(page.getByTestId('shipment-filter-more')).toHaveAttribute('aria-expanded', 'true');
  await rangePicker(page).click();
  await day(page, '9/12/2026').click();
  await day(page, '10/12/2026').click();
  await expect(rangePicker(page)).toHaveText('09/12/2026 – 10/12/2026');
  await expect(search).toHaveAttribute('aria-invalid', 'true');
  expect(queries).toHaveLength(1);

  await search.fill(' ghn 001 ');
  await search.press('Enter');
  await expect.poll(() => queries.length).toBe(2);
  expect(queries[1]).toEqual({
    limit: '20',
    created_from: '2026-12-09',
    created_to: '2026-12-10',
    q: 'ghn 001',
  });
  await field('Trạng thái').selectOption({ label: 'Đã giao' });
  await expect.poll(() => queries.length).toBe(3);
  await field('Hãng vận chuyển').selectOption({ label: 'GHTK' });
  await expect.poll(() => queries.length).toBe(4);
  await field('Kho').selectOption({ label: 'Kho Sài Gòn' });
  await expect.poll(() => queries.length).toBe(5);
  const applied = {
    status: 'DELIVERED',
    carrier_code: 'GHTK',
    created_from: '2026-12-09',
    created_to: '2026-12-10',
    warehouse_id: WH_B,
    q: 'ghn 001',
  };
  expect(queries[4]).toEqual({ limit: '20', ...applied });
  const url = new URL(page.url());
  expect(Object.fromEntries(url.searchParams)).toEqual({ period: '7d', ...applied });
  await expect(page.getByTestId('shipment-filter-chip-createdFrom')).toHaveText(
    'Tạo từ ngày: 2026-12-09'
  );
  await expect(page.getByTestId('shipment-filter-chip-createdTo')).toHaveText(
    'Đến ngày: 2026-12-10'
  );
  await expect(page.getByTestId('shipment-filter-chip-status')).toHaveText('Trạng thái: Đã giao');
  await expect(page.getByTestId('shipment-filter-chip-warehouseId')).toHaveText('Kho: Kho Sài Gòn');

  // Reload opens the same filtered list; Back returns to the unfiltered one.
  await page.goto(`${ORIGIN}${SCREEN}`);
  await open(page, url.pathname + url.search);
  await expect.poll(() => queries.length).toBe(6);
  expect(queries[5]).toEqual({ limit: '20', ...applied });
  await expect(field('Trạng thái')).toHaveValue('DELIVERED');
  await expect(search).toHaveValue('ghn 001');
  // Filters in force behind the disclosure keep it open, with their count on the toggle.
  await expect(page.getByTestId('shipment-filter-more')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('shipment-filter-more')).toContainText('3');

  await search.fill('none');
  await search.press('Enter');
  await expect(page.getByTestId('shipment-list-filtered-empty')).toBeVisible();
  await page.goBack();
  await expect.poll(() => queries.length).toBe(8);
  expect(queries[7]).toEqual({ limit: '20', ...applied });
  await expect(search).toHaveValue('ghn 001');

  // Removing one chip drops just that filter.
  await page.getByRole('button', { name: 'Bỏ lọc Hãng vận chuyển: GHTK' }).click();
  await expect.poll(() => queries.length).toBe(9);
  const { carrier_code: _carrier, ...withoutCarrier } = applied;
  expect(queries[8]).toEqual({ limit: '20', ...withoutCarrier });

  await page.getByTestId('shipment-filter-clear').click();
  await expect.poll(() => queries.length).toBe(10);
  expect(queries[9]).toEqual({ limit: '20' });
  expect(new URL(page.url()).search).toBe('?period=7d');
  await expect(row(page, 1)).toBeVisible();
  await expect(page.getByTestId('shipment-filter-clear')).toHaveCount(0);
});

test('choosing two dates sends one request and creates one history entry', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
  await open(page, `${SCREEN}?period=7d`);
  await expect(row(page, 1)).toBeVisible();
  const history = await page.evaluate(() => window.history.length);
  await page.getByTestId('shipment-filter-more').click();
  await rangePicker(page).click();
  await day(page, '10/12/2026').click();
  expect(queries).toEqual([{ limit: '20' }]);
  expect(await page.evaluate(() => window.history.length)).toBe(history);
  await day(page, '9/12/2026').click();
  await expect(row(page, 1)).toBeVisible();
  await expect.poll(() => queries.length).toBe(2);
  expect(queries[1]).toEqual({ limit: '20', created_from: '2026-12-09', created_to: '2026-12-10' });
  expect(await page.evaluate(() => window.history.length)).toBe(history + 1);
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    period: '7d',
    created_from: '2026-12-09',
    created_to: '2026-12-10',
  });
});

for (const { initial, before, label, key, display } of [
  {
    initial: '?period=7d',
    before: { limit: '20' },
    label: 'Chỉ từ ngày này',
    key: 'created_from',
    display: 'Từ 01/12/2026',
  },
  {
    initial: '?period=7d&created_from=2026-12-09',
    before: { limit: '20', created_from: '2026-12-09' },
    label: 'Chỉ đến ngày này',
    key: 'created_to',
    display: 'Đến 01/12/2026',
  },
]) {
  test(`direct ${key} choice sends one shipment request and adds one history entry`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
    await open(page, `${SCREEN}${initial}`);
    await expect(row(page, 1)).toBeVisible();
    const history = await page.evaluate(() => window.history.length);
    if (!before.created_from) await page.getByTestId('shipment-filter-more').click();
    await rangePicker(page).click();
    await day(page, '1/12/2026').click();
    expect(queries).toEqual([before]);
    expect(await page.evaluate(() => window.history.length)).toBe(history);

    await page.getByRole('button', { name: label, exact: true }).click();
    await expect.poll(() => queries.length).toBe(2);
    await expect(row(page, 1)).toBeVisible();
    await expect(rangePicker(page)).toHaveText(display);
    expect(queries).toEqual([before, { limit: '20', [key]: '2026-12-01' }]);
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
      period: '7d',
      [key]: '2026-12-01',
    });
    expect(await page.evaluate(() => window.history.length)).toBe(history + 1);
    await page.goBack();
    await expect.poll(() => queries.length).toBe(3);
    expect(queries[2]).toEqual(before);
    expect(new URL(page.url()).search).toBe(initial);
  });
}

test('replacing a one-sided shipment link applies the preset once', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
  await open(page, `${SCREEN}?created_from=2026-12-09`);
  await expect(row(page, 1)).toBeVisible();
  expect(queries).toEqual([{ limit: '20', created_from: '2026-12-09' }]);
  const history = await page.evaluate(() => window.history.length);
  await expect(rangePicker(page)).toHaveText('Từ 09/12/2026');
  await rangePicker(page).click();
  await page.getByRole('button', { name: '7 ngày', exact: true }).click();
  await expect.poll(() => queries.length).toBe(2);
  expect(queries[1]).toEqual({ limit: '20', created_from: '2026-12-04', created_to: '2026-12-10' });
  expect(await page.evaluate(() => window.history.length)).toBe(history + 1);
  await page.goBack();
  await expect.poll(() => queries.length).toBe(3);
  expect(queries[2]).toEqual(queries[0]);
});

test('dismissing a partial calendar selection keeps the active date and sends no request', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
  await open(page, `${SCREEN}?created_to=2026-12-09`);
  await expect(row(page, 1)).toBeVisible();
  const history = await page.evaluate(() => window.history.length);
  await expect(rangePicker(page)).toHaveText('Đến 09/12/2026');
  await rangePicker(page).click();
  await day(page, '1/12/2026').click();
  await page.keyboard.press('Escape');
  await expect(rangePicker(page)).toBeFocused();
  expect(queries).toEqual([{ limit: '20', created_to: '2026-12-09' }]);
  expect(new URL(page.url()).search).toBe('?created_to=2026-12-09');
  expect(await page.evaluate(() => window.history.length)).toBe(history);
});

test('an empty filtered list offers Xóa lọc as its next action', async ({ page }) => {
  handler = (route, q) => route.fulfill(q.status ? list([], null) : list([item(1)], null));
  await open(page, `${SCREEN}?status=LOST`);
  await expect(page.getByTestId('shipment-list-filtered-empty')).toBeVisible();
  await page.getByTestId('shipment-list-empty-clear').click();
  await expect(row(page, 1)).toBeVisible();
  expect(queries.at(-1)).toEqual({ limit: '20' });
  const axe = await new AxeBuilder({ page }).include('main').analyze();
  expect(axe.violations).toEqual([]);
});

test('Tải thêm appends; a failed load keeps rows with retry; INVALID_CURSOR restarts', async ({
  page,
}) => {
  let refuse = false;
  let fail = true;
  handler = (route, q) => {
    if (!q.cursor) return route.fulfill(list([item(1), item(2)], 'c1'));
    if (refuse)
      return route.fulfill(
        failure(400, 'cursor-1', [
          { field: 'cursor', code: 'INVALID_CURSOR', message: SERVER_TEXT },
        ])
      );
    if (fail) {
      fail = false;
      return route.fulfill(failure(503, 'more-1'));
    }
    return route.fulfill(list([item(2), item(3)], null, 'list-2'));
  };
  allow(page, 503, 400);
  await open(page);
  await expect(row(page, 2)).toBeVisible();
  await expect(page.getByTestId('shipment-list-count')).toHaveText(
    'Đang hiển thị 2 vận đơn, còn vận đơn cũ hơn.'
  );

  await page.getByTestId('shipment-list-load-more').click();
  await expect(page.getByTestId('shipment-list-more-error')).toContainText('more-1');
  await expect(row(page, 1)).toBeVisible();
  await expect(page.getByTestId('shipment-list-load-more')).toHaveText('Thử tải thêm lại');
  await page.getByTestId('shipment-list-load-more').click();
  await expect(row(page, 3)).toBeVisible();
  await expect(page.locator('[data-testid^="shipment-row-"]')).toHaveCount(3);
  await expect(page.getByTestId('shipment-list-load-more')).toHaveCount(0);
  expect(queries).toEqual([
    { limit: '20' },
    { limit: '20', cursor: 'c1' },
    { limit: '20', cursor: 'c1' },
  ]);

  await page.getByTestId('shipment-list-refresh').click();
  await expect(page.getByTestId('shipment-list-load-more')).toBeVisible();
  refuse = true;
  await page.getByTestId('shipment-list-load-more').click();
  await expect(page.getByTestId('shipment-list-restarted')).toBeVisible();
  await expect(page.locator('[data-testid^="shipment-row-"]')).toHaveCount(2);
  expect(queries.slice(3)).toEqual([
    { limit: '20' },
    { limit: '20', cursor: 'c1' },
    { limit: '20' },
  ]);
});

test('empty list says "Chưa có vận đơn"', async ({ page }) => {
  handler = (route) => route.fulfill(list([], null, 'empty-1'));
  await open(page);
  await expect(page.getByTestId('shipment-list-empty')).toContainText('Chưa có vận đơn');
  await expect(page.getByText('empty-1', { exact: true })).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText('empty-1', { exact: true })).toBeVisible();
});

test('an off-contract or failed answer shows the error with its lookup code and Thử lại', async ({
  page,
}) => {
  let n = 0;
  handler = (route) => {
    n += 1;
    if (n === 1)
      return route.fulfill({
        json: {
          data: { items: [item(1), { ...item(2), phone: '0900000000' }], next_cursor: null },
          meta: { correlation_id: 'odd-1', limit: 20 },
        },
      });
    if (n === 2) return route.fulfill(failure(500, 'boom-1'));
    return route.fulfill(list([item(1)], null));
  };
  allow(page, 500);
  await open(page);
  await expect(page.getByTestId('shipment-list-error')).toContainText('odd-1');
  // Never part of an answer: not even the valid first row is shown.
  await expect(page.locator('[data-testid^="shipment-row-"]')).toHaveCount(0);
  await page.getByTestId('shipment-list-retry').click();
  await expect(page.getByTestId('shipment-list-error')).toContainText('boom-1');
  await page.getByTestId('shipment-list-retry').click();
  await expect(row(page, 1)).toBeVisible();
});

test('a filter the API refuses shows the filter alert, never server text', async ({ page }) => {
  allow(page, 400);
  handler = (route) =>
    route.fulfill(
      failure(400, 'filter-1', [{ field: 'q', code: 'INVALID', message: SERVER_TEXT }])
    );
  await open(page, `${SCREEN}?q=abc`);
  await expect(page.getByTestId('shipment-list-invalid-filter')).toContainText('filter-1');
});

test('a 403 shows the forbidden state and hides the list', async ({ page }) => {
  allow(page, 403);
  handler = (route) => route.fulfill(failure(403, 'deny-1'));
  await open(page);
  await expect(page.getByTestId('shipment-list-forbidden')).toContainText(
    'Bạn không có quyền xem danh sách vận đơn'
  );
  await expect(page.getByTestId('shipment-filter-form')).toHaveCount(0);
});

test('a 401 asks to sign in again and logs out before leaving', async ({ page }) => {
  allow(page, 401);
  handler = (route) => route.fulfill(failure(401, 'lapse-1'));
  await open(page);
  await expect(page.getByTestId('shipment-list-session')).toBeVisible();
  await page.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('without warehouse names the list hides IDs and selection opens bulk print', async ({
  page,
}) => {
  allow(page, 403);
  warehouses = (route) => route.fulfill(failure(403, 'wh-deny'));
  handler = (route) => route.fulfill(list([item(1), item(2)], null));
  await open(page, SCREEN, ['shipment:track_exceptions', 'shipment:print_handover']);
  await expect(row(page, 1)).toContainText('Chưa rõ tên kho');
  await expect(row(page, 1)).not.toContainText(WH_A.slice(0, 8));
  await expect(page.getByTestId('shipment-list-print')).toHaveCount(0);
  await row(page, 1).getByRole('checkbox').check();
  await row(page, 2).getByRole('checkbox').check();
  await expect(page.getByTestId('shipment-list-print')).toHaveAttribute(
    'href',
    `/shipments/labels?ids=${id(1)},${id(2)}`
  );
});

test('390px: shipment rows stack without hiding fields or overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  handler = (route) => route.fulfill(list([item(1), item(2)], 'c1'));
  await open(page);
  await expect(row(page, 1)).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const scroller = page.getByTestId('shipment-list-scroll');
  expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(row(page, 1)).toHaveCSS('display', 'grid');
  await expect(row(page, 1).getByRole('link', { name: 'GHN001VN' })).toBeVisible();
  await expect(row(page, 1).getByRole('cell').filter({ hasText: '1.250.000 ₫' })).toBeVisible();
  await expect(row(page, 1).getByText('Kho Hà Nội', { exact: true })).toBeVisible();
  await page.getByTestId('shipment-list-load-more').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('shipment-list-load-more')).toBeInViewport();
  await expect(page.getByLabel('Tìm mã vận đơn hoặc mã đơn', { exact: true })).toBeVisible();
});
