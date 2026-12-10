import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-PUP-01 Slice B1 (AC-PUP-01-13, AC-PUP-01-14): the real pickup page, AuthProvider and fetch
// decoding run in Chromium; only listPickupRequests and cancelPickupRequest answers are stubbed
// through page.route (no app server, no database).
const ORIGIN = 'http://pickups.test';
const R1 = '00000000-0000-4000-8000-0000000000a1';
const R2 = '00000000-0000-4000-8000-0000000000a2';
const USER = '00000000-0000-4000-8000-0000000000f1';
const W1 = '00000000-0000-4000-8000-0000000000d1';
const W2 = '00000000-0000-4000-8000-0000000000d2';
const SECRET = 'internal detail: relation pickup_requests on db-host-7';
const DATE = '2026-12-04';

const request = (id: string, extra: object = {}) => ({
  id,
  status: 'REQUESTED',
  carrier_account_id: '00000000-0000-4000-8000-0000000000c1',
  carrier_code: 'GHN',
  warehouse_id: W1,
  pickup_date: DATE,
  shift: 'MORNING',
  window_start: '2026-12-04T01:00:00.000Z',
  window_end: '2026-12-04T05:00:00.000Z',
  shipment_ids: ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'],
  created_by: USER,
  created_at: '2026-12-03T10:00:00.000Z',
  cancelled_at: null,
  cancelled_by: null,
  ...extra,
});
const cancelled = (id: string) =>
  request(id, {
    status: 'CANCELLED',
    cancelled_at: '2026-12-04T00:30:00.000Z',
    cancelled_by: USER,
  });
const json = (status: number, body: object, correlation = `corr-${status}`) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': correlation },
  body: JSON.stringify(body),
});
const listOk = (data: object[], next: string | null = null, correlation = 'corr-list') =>
  json(200, { data, meta: { correlation_id: correlation, next_cursor: next } }, correlation);
const one = (data: object, correlation = 'corr-cancel') =>
  json(200, { data, meta: { correlation_id: correlation } }, correlation);
const error = (status: number, code: string) =>
  json(status, {
    error: { code, message: SECRET, retryable: false },
    meta: { correlation_id: `corr-${status}` },
  });

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { PickupRequestsPage } from './src/features/pickup-requests/PickupRequestsPage';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountPickups = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><PickupRequestsPage /></AuthProvider>);`,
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

test.beforeEach(async ({ page }) => {
  // The screen opens on today's Vietnam date (UTC+7): 2026-12-04 10:00 there.
  await page.clock.setFixedTime(new Date('2026-12-04T03:00:00.000Z'));
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Yêu cầu lấy hàng</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Thủ kho' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

interface Answers {
  list?: (url: URL, n: number) => object | Promise<object>;
  cancel?: (n: number) => object;
  warehouses?: (n: number) => object | Promise<object>;
}

const warehousesOk = () =>
  json(200, {
    success: true,
    data: [
      { id: W1, merchant_id: 'm1', name: 'Kho Quận 7', code: 'WH-Q7' },
      { id: W2, merchant_id: 'm1', name: 'Kho Đà Nẵng', code: 'WH-DN' },
    ],
    meta: { total: 2, page: 1, limit: null, correlation_id: 'corr-warehouses' },
  });

/** Routes the list, cancel and warehouse directory before mounting the real pickup panel. */
async function serve(page: Page, answers: Answers) {
  const lists: URL[] = [];
  const warehouses: URL[] = [];
  const cancels: { url: string; body: string | null; key: string | undefined }[] = [];
  await page.route(`${ORIGIN}/api/v1/warehouses`, async (route) => {
    const req = route.request();
    expect(req.method()).toBe('GET');
    expect(req.headers().authorization).toBe('Bearer session-token');
    warehouses.push(new URL(req.url()));
    await route.fulfill(await (answers.warehouses?.(warehouses.length) ?? warehousesOk()));
  });
  await page.route(
    (url) => url.origin === ORIGIN && url.pathname.startsWith('/api/v1/pickup-requests'),
    async (route: Route) => {
      const req = route.request();
      expect(req.headers().authorization).toBe('Bearer session-token');
      const url = new URL(req.url());
      if (req.method() === 'GET') {
        lists.push(url);
        return route.fulfill(
          await (answers.list ?? (() => listOk([request(R1)])))(url, lists.length)
        );
      }
      expect(req.method()).toBe('POST');
      cancels.push({
        url: url.pathname,
        body: req.postData(),
        key: req.headers()['idempotency-key'],
      });
      await route.fulfill((answers.cancel ?? (() => one(cancelled(R1))))(cancels.length));
    }
  );
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountPickups: () => void }).mountPickups());
  return { lists, warehouses, cancels };
}

async function confirmCancel(page: Page) {
  await page.getByTestId('pickup-cancel').click();
  await expect(page.getByTestId('pickup-cancel-dialog')).toContainText('2 kiện');
  await page.getByRole('button', { name: 'Xác nhận hủy' }).dblclick();
}

test("AC-13: the keeper sees the day's requests from the API, filters them and pages on", async ({
  page,
}) => {
  const { lists } = await serve(page, {
    list: (url) =>
      url.searchParams.get('cursor') === 'next_1'
        ? listOk([request(R2, { status: 'HANDED_OVER', shift: 'AFTERNOON' })], null, 'corr-2')
        : listOk([request(R1)], 'next_1'),
  });
  const rows = page.getByTestId('pickup-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('GHN');
  await expect(rows.first()).toContainText('Ca sáng (08:00–12:00)');
  await expect(rows.first()).toContainText('2 kiện');
  await expect(rows.first().getByTestId('pickup-status')).toHaveText('Đã yêu cầu');
  await expect(rows.first().getByRole('link', { name: 'Bàn giao' })).toHaveAttribute(
    'href',
    `/pickups/${R1}/handover`
  );
  expect(Object.fromEntries(lists[0].searchParams)).toEqual({ pickup_date: DATE });
  await page.getByTestId('pickup-list-more').click();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1).getByTestId('pickup-status')).toHaveText('Đã bàn giao');
  await expect(rows.nth(1).getByTestId('pickup-cancel')).toHaveCount(0);
  await expect(page.getByTestId('pickup-list-more')).toHaveCount(0);
  expect(lists[1].searchParams.get('cursor')).toBe('next_1');
  expect(await new AxeBuilder({ page }).analyze().then((r) => r.violations)).toEqual([]);
  await page.getByTestId('pickup-status-filter').selectOption('CANCELLED');
  await page.getByTestId('pickup-date').fill('2026-12-05');
  await expect.poll(() => lists.length).toBe(4);
  expect(Object.fromEntries(lists[3].searchParams)).toEqual({
    pickup_date: '2026-12-05',
    status: 'CANCELLED',
  });
});

test('AC-14: a confirmed cancel is sent once, with no body or key, and shows the API answer', async ({
  page,
}) => {
  const { cancels } = await serve(page, {});
  await page.getByTestId('pickup-cancel').click();
  await page.getByRole('button', { name: 'Quay lại' }).click();
  await expect(page.getByTestId('pickup-cancel-dialog')).toHaveCount(0);
  expect(cancels).toHaveLength(0);
  await confirmCancel(page);
  await expect(page.getByTestId('pickup-status')).toHaveText('Đã hủy');
  await expect(page.getByTestId('pickup-cancel')).toHaveCount(0);
  expect(cancels).toEqual([
    { url: `/api/v1/pickup-requests/${R1}/cancel`, body: null, key: undefined },
  ]);
});

test('AC-16: switching warehouses discards a pending page, keeps the new scope and clears the cursor', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'fetch') requests.push(new URL(request.url()).pathname);
  });
  let releasePrevious: (answer: object) => void = () => {};
  const pending = new Promise<object>((resolve) => {
    releasePrevious = resolve;
  });
  const { lists, warehouses } = await serve(page, {
    list: (url) => {
      const warehouse = url.searchParams.get('warehouse_id');
      const cursor = url.searchParams.get('cursor');
      if (warehouse === W1 && cursor) return pending;
      if (warehouse === W1) return listOk([request(R1)], 'next_1');
      if (warehouse === W2)
        return listOk([request(R2, { warehouse_id: W2, carrier_code: 'GHTK' })]);
      return listOk([request(R1), request(R2, { warehouse_id: W2, carrier_code: 'GHTK' })]);
    },
  });
  const warehouse = page.getByLabel('Kho lấy hàng');
  const rows = page.getByTestId('pickup-row');
  await expect(warehouse).toBeEnabled();
  await expect(rows).toHaveCount(2);
  expect(warehouses).toHaveLength(1);
  expect(warehouses[0].search).toBe('');
  await warehouse.selectOption(W1);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('GHN');
  await page.getByTestId('pickup-list-more').click();
  await expect.poll(() => lists.length).toBe(3);
  const previous = page.waitForEvent('requestfailed', {
    predicate: (request) => new URL(request.url()).searchParams.get('cursor') === 'next_1',
  });
  await warehouse.selectOption(W2);
  await previous;
  releasePrevious(listOk([request(R1)]));
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('GHTK');
  await warehouse.selectOption('');
  await expect(rows).toHaveCount(2);
  expect(lists.map((url) => Object.fromEntries(url.searchParams))).toEqual([
    { pickup_date: DATE },
    { pickup_date: DATE, warehouse_id: W1 },
    { pickup_date: DATE, warehouse_id: W1, cursor: 'next_1' },
    { pickup_date: DATE, warehouse_id: W2 },
    { pickup_date: DATE },
  ]);
  expect(
    requests.every((pathname) =>
      ['/api/v1/warehouses', '/api/v1/pickup-requests'].includes(pathname)
    )
  ).toBe(true);
  expect(errors).toEqual([]);
});

test('AC-16: a failed warehouse directory leaves the daily list usable and can be retried', async ({
  page,
}) => {
  const { lists, warehouses } = await serve(page, {
    warehouses: (n) => (n === 1 ? error(500, 'INTERNAL_ERROR') : warehousesOk()),
  });
  const warehouse = page.getByLabel('Kho lấy hàng');
  await expect(page.getByTestId('pickup-row')).toHaveCount(1);
  await expect(warehouse).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('Không tải được kho lấy hàng.');
  await expect(page.getByRole('alert')).not.toContainText(SECRET);
  await page.getByRole('button', { name: 'Thử tải lại kho' }).click();
  await expect(warehouse).toBeEnabled();
  await expect(warehouse.getByRole('option')).toHaveCount(3);
  expect(lists).toHaveLength(1);
  expect(warehouses).toHaveLength(2);
});

test('AC-16: a forbidden directory leaves the unfiltered daily list available', async ({
  page,
}) => {
  const { lists } = await serve(page, { warehouses: () => error(403, 'PERMISSION_DENIED') });
  await expect(page.getByLabel('Kho lấy hàng')).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('Bạn chưa có quyền xem danh sách kho.');
  await expect(page.getByRole('button', { name: 'Thử tải lại kho' })).toHaveCount(0);
  await expect(page.getByTestId('pickup-row')).toHaveCount(1);
  expect(lists[0].searchParams.has('warehouse_id')).toBe(false);
});

test('AC-14: a lost cancel answer is asked again and the same request comes back', async ({
  page,
}) => {
  const { cancels } = await serve(page, {
    cancel: (n) => (n === 1 ? error(500, 'INTERNAL_ERROR') : one(cancelled(R1), 'corr-again')),
  });
  await confirmCancel(page);
  const state = page.getByTestId('pickup-unavailable');
  await expect(state).toContainText('Chưa nhận được kết quả');
  const reference = state.getByText('corr-500', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await state.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(state).not.toContainText(SECRET);
  await expect(page.getByTestId('pickup-status')).toHaveText('Đã yêu cầu');
  await page.getByTestId('pickup-cancel-retry').click();
  await expect(page.getByTestId('pickup-status')).toHaveText('Đã hủy');
  expect(cancels).toHaveLength(2);
  expect(cancels[1]).toEqual(cancels[0]);
});

test('AC-14: a request the courier already took cannot be cancelled', async ({ page }) => {
  await serve(page, { cancel: () => error(409, 'PICKUP_CANCEL_NOT_ALLOWED') });
  await confirmCancel(page);
  const state = page.getByTestId('pickup-cancel-not-allowed');
  await expect(state).toContainText('tài xế đã nhận hàng');
  const reference = state.getByText('corr-409', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await state.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(state).not.toContainText(SECRET);
  await expect(page.getByTestId('pickup-list-reload')).toBeVisible();
});

test('AC-13: a role without shipment:print_handover gets the forbidden state', async ({ page }) => {
  await serve(page, { list: () => error(403, 'PERMISSION_DENIED') });
  const state = page.getByTestId('state-forbidden');
  await expect(state).toContainText('Cần quyền in/bàn giao vận đơn');
  await expect(state).not.toContainText('shipment:print_handover');
  const reference = state.getByText('corr-403', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await state.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(state).not.toContainText(SECRET);
});

test('AC-13: an undecodable page is a fixed error with its lookup code, never partly shown', async ({
  page,
}) => {
  await serve(page, { list: () => listOk([request(R1), request(R2, { status: 'SUBMITTED' })]) });
  const state = page.getByTestId('state-error');
  await expect(state).toContainText('Chưa tải được danh sách');
  const reference = state.getByText('corr-list', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await state.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(page.getByTestId('pickup-row')).toHaveCount(0);
});

test('AC-13: a 401 signs out and promises no lookup code', async ({ page }) => {
  await serve(page, { list: () => error(401, 'SESSION_INVALID') });
  const state = page.getByTestId('pickup-signed-out');
  await expect(state).toBeVisible();
  await expect(state).not.toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('AC-13: date, status and warehouse live in the address across Back, Forward and clearing', async ({
  page,
}) => {
  await page.evaluate(() => window.history.replaceState(null, '', '/?tab=day'));
  const { lists } = await serve(page, {});
  const warehouse = page.getByRole('combobox', { name: 'Kho lấy hàng' });
  const status = page.getByTestId('pickup-status-filter');
  await expect(page.getByTestId('pickup-row')).toHaveCount(1);
  await expect(page.getByTestId('pickup-clear-filters')).toHaveCount(0);
  await expect(warehouse).toBeEnabled();

  await page.getByTestId('pickup-date').fill('2026-12-05');
  await expect(page).toHaveURL(/\/\?tab=day&date=2026-12-05$/);
  await status.selectOption('CANCELLED');
  await expect(page).toHaveURL(/\/\?tab=day&date=2026-12-05&status=CANCELLED$/);
  await warehouse.selectOption(W2);
  await expect(page).toHaveURL(
    new RegExp(`[?]tab=day&date=2026-12-05&status=CANCELLED&warehouse_id=${W2}$`)
  );
  await expect.poll(() => lists.length).toBe(4);

  await page.goBack();
  await expect(warehouse).toHaveValue('');
  await expect(status).toHaveValue('CANCELLED');
  await expect.poll(() => lists.length).toBe(5);
  await page.goBack();
  await expect(status).toHaveValue('');
  await expect(page.getByTestId('pickup-date')).toHaveValue('2026-12-05');
  await expect.poll(() => lists.length).toBe(6);
  await page.goForward();
  await expect(status).toHaveValue('CANCELLED');
  await expect.poll(() => lists.length).toBe(7);
  await page.goForward();
  await expect(warehouse).toHaveValue(W2);
  await expect.poll(() => lists.length).toBe(8);

  await page.getByTestId('pickup-clear-filters').click();
  await expect(page).toHaveURL(/\/\?tab=day$/);
  await expect(page.getByTestId('pickup-date')).toHaveValue(DATE);
  await expect(page.getByTestId('pickup-clear-filters')).toHaveCount(0);
  await expect.poll(() => lists.length).toBe(9);
  const day = { pickup_date: '2026-12-05' };
  const cancelledDay = { ...day, status: 'CANCELLED' };
  expect(lists.map((url) => Object.fromEntries(url.searchParams))).toEqual([
    { pickup_date: DATE },
    day,
    cancelledDay,
    { ...cancelledDay, warehouse_id: W2 },
    cancelledDay,
    day,
    cancelledDay,
    { ...cancelledDay, warehouse_id: W2 },
    { pickup_date: DATE },
  ]);
});

test('AC-13: an opened filter address sends one scoped request', async ({ page }) => {
  await page.evaluate(
    (w) =>
      window.history.replaceState(
        null,
        '',
        `/?date=2026-12-06&status=HANDED_OVER&warehouse_id=${w}`
      ),
    W1
  );
  const { lists } = await serve(page, {
    list: () =>
      listOk([request(R1, { status: 'HANDED_OVER', pickup_date: '2026-12-06', warehouse_id: W1 })]),
  });
  await expect(page.getByTestId('pickup-row')).toHaveCount(1);
  await expect(page.getByTestId('pickup-date')).toHaveValue('2026-12-06');
  await expect(page.getByTestId('pickup-status-filter')).toHaveValue('HANDED_OVER');
  await expect(page.getByRole('combobox', { name: 'Kho lấy hàng' })).toHaveValue(W1);
  await expect(page.getByTestId('pickup-clear-filters')).toBeVisible();
  expect(lists.map((url) => Object.fromEntries(url.searchParams))).toEqual([
    { pickup_date: '2026-12-06', status: 'HANDED_OVER', warehouse_id: W1 },
  ]);
});

test('AC-13: invalid filters in the address fall back to the defaults', async ({ page }) => {
  const other = '00000000-0000-4000-8000-0000000000d9';
  await page.evaluate(
    (w) =>
      window.history.replaceState(null, '', `/?date=2026-02-30&status=LOST&warehouse_id=${w}&x=1`),
    other
  );
  const { lists } = await serve(page, {});
  await expect(page.getByTestId('pickup-row')).toHaveCount(1);
  await expect(page.getByTestId('pickup-date')).toHaveValue(DATE);
  await expect(page.getByTestId('pickup-status-filter')).toHaveValue('');
  // A warehouse outside the user's directory is not applied and leaves the address in place.
  await expect(page).toHaveURL(/\/\?x=1$/);
  await expect(page.getByTestId('pickup-clear-filters')).toHaveCount(0);
  await expect.poll(() => lists.at(-1)?.searchParams.has('warehouse_id')).toBe(false);
  expect(Object.fromEntries(lists.at(-1)?.searchParams ?? [])).toEqual({ pickup_date: DATE });
});

test('AC-13: an unknown address warehouse waits for a slow directory, then lists once unfiltered', async ({
  page,
}) => {
  const other = '00000000-0000-4000-8000-0000000000d9';
  await page.evaluate(
    (w) => window.history.replaceState(null, '', `/?status=CANCELLED&warehouse_id=${w}`),
    other
  );
  let release = () => {};
  const directory = new Promise<void>((resolve) => {
    release = resolve;
  });
  let asked = () => {};
  const directoryAsked = new Promise<void>((resolve) => {
    asked = resolve;
  });
  const { lists } = await serve(page, {
    list: () => listOk([cancelled(R1)]),
    warehouses: () => {
      asked();
      return directory.then(warehousesOk);
    },
  });
  await directoryAsked;
  await expect(page.getByTestId('pickup-awaiting-warehouses')).toBeVisible();
  await expect(page.getByTestId('pickup-row')).toHaveCount(0);
  expect(lists).toHaveLength(0);

  release();
  await expect(page.getByTestId('pickup-row')).toHaveCount(1);
  await expect(page).toHaveURL(/\/\?status=CANCELLED$/);
  await expect(page.getByRole('combobox', { name: 'Kho lấy hàng' })).toHaveValue('');
  expect(lists.map((url) => Object.fromEntries(url.searchParams))).toEqual([
    { pickup_date: DATE, status: 'CANCELLED' },
  ]);
});
