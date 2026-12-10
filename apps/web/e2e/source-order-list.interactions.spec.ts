import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// FEAT-COM-11 design foundation: the /orders list filters on the shared FilterBar. Every committed
// change applies on its own; GET /api/v1/orders answers through page.route, so no app server runs.
const ORIGIN = 'http://orders-list.test';
const ID = (n: number) => `5d1c0a2e-0000-4000-8000-${String(n).padStart(12, '0')}`;
const order = (n: number) => ({
  id: ID(n),
  source_system: 'MANUAL',
  source_order_code: `DH-${1000 + n}`,
  warehouse_id: null,
  branch_id: null,
  recipient: { name: 'Nguyễn Thị Hồng Nhung', phone: '090****567' },
  province: 'TP. Hồ Chí Minh',
  district: 'Quận 1',
  ward: null,
  expected_cod_vnd: 450000,
  fee_payer: 'RECIPIENT',
  created_at: '2026-12-02T08:00:00.000Z',
  pii_masked: true,
});

type Query = Record<string, string>;
let script = '';
let queries: Query[] = [];
const problems = new Map<Page, string[]>();

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const out = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { SourceOrderList } from './src/features/orders/source-order';
        import { ShellTargets } from './src/components/shell/AppShell';
        import { getNavigation } from './src/components/shell/navigation';
        createRoot(document.getElementById('root')).render(
          <ShellTargets.Provider value={getNavigation(['order:view', 'order:view_create'])}>
            <main><SourceOrderList /></main>
          </ShellTargets.Provider>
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
  script = out.outputFiles[0].text as string;
});

test.beforeEach(async ({ page }) => {
  const list: string[] = [];
  problems.set(page, list);
  queries = [];
  page.on('pageerror', (error) => list.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource'))
      list.push(`console.error: ${message.text()}`);
  });
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== ORIGIN)
      list.push(`unexpected request: ${url.href}`);
  });
  await page.route(`${ORIGIN}/orders`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/v1/orders' || route.request().method() !== 'GET') {
      list.push(`unexpected API call: ${route.request().method()} ${url.pathname}`);
      return route.abort();
    }
    const q = Object.fromEntries(url.searchParams);
    queries.push(q);
    const data = q.recipient_name === 'Không ai' ? [] : [order(1), order(2)];
    return route.fulfill({
      json: { data, meta: { correlation_id: 'o-1', page: 1, page_size: 20, has_more: false } },
    });
  });
  await page.goto(`${ORIGIN}/orders`);
  await page.evaluate(() => localStorage.setItem('shipde_token', 'orders-list-session'));
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId(`source-order-row-${ID(1)}`)).toBeVisible();
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
});

const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });

test('search and text filters apply on Enter, chips remove them, Xóa lọc clears all', async ({
  page,
}) => {
  expect(queries).toEqual([{ page: '1', page_size: '20' }]);
  await field(page, 'Mã đơn nguồn').fill('DH-1001');
  await field(page, 'Mã đơn nguồn').press('Enter');
  await expect.poll(() => queries.length).toBe(2);
  expect(queries[1]).toEqual({ page: '1', page_size: '20', source_order_code: 'DH-1001' });

  // A refused name stays in the browser with its message.
  await field(page, 'Tên người nhận').fill('A');
  await field(page, 'Tên người nhận').press('Enter');
  await expect(field(page, 'Tên người nhận')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Tên người nhận từ 2 đến 255 ký tự.')).toBeVisible();
  expect(queries).toHaveLength(2);

  await field(page, 'Tên người nhận').fill('Không ai');
  await field(page, 'Tên người nhận').blur();
  await expect.poll(() => queries.length).toBe(3);
  await expect(page.getByTestId('source-order-list-empty')).toBeVisible();
  await expect(page.getByTestId('order-filter-chip-recipient_name')).toHaveText(
    'Tên người nhận: Không ai'
  );

  await page.getByRole('button', { name: 'Bỏ lọc Tên người nhận: Không ai' }).click();
  await expect.poll(() => queries.length).toBe(4);
  expect(queries[3]).toEqual({ page: '1', page_size: '20', source_order_code: 'DH-1001' });

  await page.getByTestId('order-filter-clear').click();
  await expect.poll(() => queries.length).toBe(5);
  expect(queries[4]).toEqual({ page: '1', page_size: '20' });
  await expect(page.getByTestId('order-filter-clear')).toHaveCount(0);
  const axe = await new AxeBuilder({ page }).include('main').analyze();
  expect(axe.violations).toEqual([]);
});

test('choosing a range backwards sends both dates in order in one request', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
  await page.getByTestId('order-filter-more').click();
  const picker = page.getByTestId('order-filter-created_from');
  await picker.click();
  await page.locator('button[data-day="9/12/2026"]').click();
  expect(queries).toEqual([{ page: '1', page_size: '20' }]);
  await page.locator('button[data-day="1/12/2026"]').click();
  await expect.poll(() => queries.length).toBe(2);
  expect(queries[1]).toEqual({
    page: '1',
    page_size: '20',
    created_from: '2026-12-01',
    created_to: '2026-12-09',
  });
  await expect(picker).toHaveText('01/12/2026 – 09/12/2026');
  await expect(page).toHaveURL(`${ORIGIN}/orders`);
  await expect(page.getByTestId('order-filter-more')).toContainText('2');
  const endChip = page.getByTestId('order-filter-chip-created_to');
  await expect(endChip).toHaveText('Đến ngày: 2026-12-09');
  await endChip.getByRole('button').click();
  await expect.poll(() => queries.length).toBe(3);
  expect(queries[2]).toEqual({ page: '1', page_size: '20', created_from: '2026-12-01' });
  await expect(picker).toHaveText('Từ 01/12/2026');
  await expect(page.getByTestId('order-filter-chip-created_from')).toHaveText(
    'Tạo từ ngày: 2026-12-01'
  );
  await expect(page.getByTestId('order-filter-more')).toContainText('1');
});

test('choosing either single bound directly applies only that date in one request', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
  await page.getByTestId('order-filter-more').click();
  const picker = page.getByTestId('order-filter-created_from');
  await picker.click();
  const from = page.getByRole('button', { name: 'Chỉ từ ngày này', exact: true });
  await expect(from).toBeDisabled();
  await page.locator('button[data-day="1/12/2026"]').click();
  expect(queries).toEqual([{ page: '1', page_size: '20' }]);
  await from.click();
  await expect.poll(() => queries.length).toBe(2);
  await expect(page.getByTestId(`source-order-row-${ID(1)}`)).toBeVisible();
  await expect(picker).toHaveText('Từ 01/12/2026');
  await expect(page.getByTestId('order-filter-chip-created_from')).toHaveText(
    'Tạo từ ngày: 2026-12-01'
  );
  await expect(page.getByTestId('order-filter-chip-created_to')).toHaveCount(0);
  expect(queries).toEqual([
    { page: '1', page_size: '20' },
    { page: '1', page_size: '20', created_from: '2026-12-01' },
  ]);

  await picker.click();
  await page.locator('button[data-day="9/12/2026"]').click();
  expect(queries).toHaveLength(2);
  await page.getByRole('button', { name: 'Chỉ đến ngày này', exact: true }).click();
  await expect.poll(() => queries.length).toBe(3);
  await expect(page.getByTestId(`source-order-row-${ID(1)}`)).toBeVisible();
  await expect(picker).toHaveText('Đến 09/12/2026');
  await expect(page.getByTestId('order-filter-chip-created_from')).toHaveCount(0);
  await expect(page.getByTestId('order-filter-chip-created_to')).toHaveText('Đến ngày: 2026-12-09');
  expect(queries.slice(2)).toEqual([{ page: '1', page_size: '20', created_to: '2026-12-09' }]);
  await expect(page).toHaveURL(`${ORIGIN}/orders`);
});

test.describe('UTC browser', () => {
  test.use({ timezoneId: 'UTC' });

  test('today preset and calendar highlight refresh at Vietnam midnight', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-10T16:30:00Z'));
    await page.getByTestId('order-filter-more').click();
    const picker = page.getByTestId('order-filter-created_from');
    const highlighted = page.getByRole('button', { name: /^Hôm nay,/ });
    await picker.click();
    await expect(highlighted).toHaveAttribute('data-day', '10/12/2026');
    await page.keyboard.press('Escape');
    await page.clock.setFixedTime(new Date('2026-12-10T18:30:00Z'));
    await picker.click();
    await expect(highlighted).toHaveAttribute('data-day', '11/12/2026');
    await page.getByRole('button', { name: 'Hôm nay', exact: true }).click();
    await expect.poll(() => queries.length).toBe(2);
    await expect(page.getByTestId(`source-order-row-${ID(1)}`)).toBeVisible();
    expect(queries).toEqual([
      { page: '1', page_size: '20' },
      { page: '1', page_size: '20', created_from: '2026-12-11', created_to: '2026-12-11' },
    ]);
    await expect(picker).toHaveText('11/12/2026');
  });
});

test('dismissing an unfinished range keeps the applied dates and sends no request', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
  await page.getByTestId('order-filter-more').click();
  const picker = page.getByTestId('order-filter-created_from');
  await picker.click();
  await page.getByRole('button', { name: '7 ngày', exact: true }).click();
  await expect.poll(() => queries.length).toBe(2);
  await picker.click();
  await page.locator('button[data-day="1/12/2026"]').click();
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await expect(picker).toHaveText('04/12/2026 – 10/12/2026');
  expect(queries).toEqual([
    { page: '1', page_size: '20' },
    { page: '1', page_size: '20', created_from: '2026-12-04', created_to: '2026-12-10' },
  ]);
});
