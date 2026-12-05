import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';

// FEAT-SRC-02 Slice B (AC-SRC-02-08): the real ingestion page, AuthProvider and fetch decoding run in
// Chromium; only ingestOrders answers are stubbed through page.route (no app server, no database).
const ORIGIN = 'http://ingest.test';
const INGEST = `${ORIGIN}/api/v1/orders/ingestions`;
const BATCH = '00000000-0000-4000-8000-0000000000b1';
const ORDER = '00000000-0000-4000-8000-0000000000c1';
const OLD_ORDER = '00000000-0000-4000-8000-0000000000c2';
const SECRET = 'internal detail: relation order_ingestions on db-host-7';
const PHONE = '0912345678';

const order = (code: string) => ({
  source_order_code: code,
  warehouse_id: '00000000-0000-4000-8000-0000000000d1',
  recipient: { name: 'Nguyễn Văn A', phone: PHONE },
  address: { line1: '12 Lê Lợi', province: 'Hà Nội' },
  items: [{ name: 'Áo', quantity: 1 }],
  parcels: [{ weight_gram: 500 }],
  expected_cod_vnd: 150000,
  fee_payer: 'RECIPIENT',
});
const ROWS = [
  { external_order_id: 'SP-1', order: order('DH-1') },
  { external_order_id: 'SP-2', order: order('DH-2') },
  { external_order_id: 'SP-3', order: { ...order('DH-3'), expected_cod_vnd: 1.5 } },
];
const rows = [
  { row_no: 1, external_order_id: 'SP-1', outcome: 'CREATED', order_id: ORDER, error: null },
  { row_no: 2, external_order_id: 'SP-2', outcome: 'REPLAYED', order_id: OLD_ORDER, error: null },
  {
    row_no: 3,
    external_order_id: 'SP-3',
    outcome: 'REJECTED',
    order_id: null,
    error: {
      code: 'VALIDATION_ERROR',
      status: 400,
      message: SECRET,
      fields: [{ field: 'orders[2].order.expected_cod_vnd', code: 'INVALID', message: SECRET }],
    },
  },
];
const json = (status: number, body: object, correlation: string) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': correlation },
  body: JSON.stringify(body),
});
const ok = (extra: object = {}) =>
  json(
    200,
    {
      data: {
        batch_id: BATCH,
        source_system: 'SAPO',
        created: 1,
        replayed: 1,
        rejected: 1,
        rows,
        ...extra,
      },
      meta: { correlation_id: 'corr-200' },
    },
    'corr-200'
  );
const error = (status: number, code: string, fields?: object[]) =>
  json(
    status,
    {
      error: { code, message: SECRET, retryable: false, fields },
      meta: { correlation_id: `corr-${status}` },
    },
    `corr-${status}`
  );

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { OrderIngestionPage } from './src/features/order-ingestion/OrderIngestionPage';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountIngest = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><OrderIngestionPage /></AuthProvider>);`,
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
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Nhận đơn</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Vận hành' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

/** Routes ingestOrders, mounts the page and records each request body. */
async function serve(page: Page, answer: (n: number) => object) {
  const sent: unknown[] = [];
  await page.route(INGEST, async (route) => {
    const req = route.request();
    expect(req.method()).toBe('POST');
    expect(req.headers().authorization).toBe('Bearer session-token');
    sent.push(req.postDataJSON());
    await route.fulfill(answer(sent.length));
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountIngest: () => void }).mountIngest());
  return sent;
}

async function sendBatch(page: Page, text = JSON.stringify({ orders: ROWS })) {
  await page.getByLabel('Nguồn đơn').selectOption('SAPO');
  await page.getByLabel(/Hoặc dán nội dung/).fill(text);
  await page.getByTestId('ingest-send').dblclick();
}

test('a loaded file is sent once and each row shows its outcome, order id or error', async ({
  page,
}) => {
  const sent = await serve(page, () => ok());
  await page.getByLabel('Nguồn đơn').selectOption('SAPO');
  await page.getByLabel('Tệp JSON xuất từ OMS/POS').setInputFiles({
    name: 'sapo.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(ROWS)),
  });
  await page.getByTestId('ingest-send').dblclick();
  await expect(page.getByTestId('ingest-result')).toContainText(
    '1 đơn mới, 1 đơn đã có từ trước, 1 dòng bị từ chối'
  );
  await expect(page.getByTestId('ingest-batch-id')).toHaveText(BATCH);
  await expect(page.getByTestId('ingest-result')).toContainText('corr-200');
  await expect(page.getByTestId('ingest-row-1')).toContainText('Đã tạo đơn');
  await expect(page.getByTestId('ingest-row-1')).toContainText(ORDER);
  await expect(page.getByTestId('ingest-row-2')).toContainText('Đã có từ trước');
  await expect(page.getByTestId('ingest-row-2')).toContainText(OLD_ORDER);
  const bad = page.getByTestId('ingest-row-3');
  await expect(bad).toContainText('Dữ liệu đơn không hợp lệ (400)');
  await expect(bad).toContainText('orders[2].order.expected_cod_vnd: INVALID');
  await expect(page.getByTestId('ingest-result')).not.toContainText(SECRET);
  expect(sent).toEqual([{ source_system: 'SAPO', orders: ROWS }]);

  const stored = await page.evaluate(
    () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
  );
  expect(stored).not.toContain(PHONE);
  expect(page.url()).not.toContain('SP-1');
  expect(await new AxeBuilder({ page }).analyze().then((r) => r.violations)).toEqual([]);
});

test('text that is not a batch is never sent', async ({ page }) => {
  const sent = await serve(page, () => ok());
  await sendBatch(page, '{"orders": []}');
  await expect(page.getByTestId('ingest-problem')).toContainText('Không tìm thấy dòng đơn nào');
  await sendBatch(page, 'SP-1, DH-1');
  await expect(page.getByTestId('ingest-problem')).toContainText('không phải JSON');
  expect(sent).toHaveLength(0);
});

test('a conflicting batch and an off-contract answer offer a resend that replays', async ({
  page,
}) => {
  const sent = await serve(page, (n) =>
    n === 1 ? error(409, 'INGESTION_CONFLICT') : n === 2 ? ok({ created: 3 }) : ok()
  );
  await sendBatch(page);
  await expect(page.getByTestId('ingest-ingestion-conflict')).toContainText('corr-409');
  await page.getByTestId('ingest-resend').click();
  await expect(page.getByTestId('ingest-unavailable')).toContainText('Chưa rõ kết quả nhận đơn');
  await expect(page.getByTestId('ingest-unavailable')).toContainText('corr-200');
  await page.getByTestId('ingest-resend').click();
  await expect(page.getByTestId('ingest-row-2')).toContainText('Đã có từ trước');
  expect(sent).toHaveLength(3);
  expect(new Set(sent.map((s) => JSON.stringify(s))).size).toBe(1);
});

for (const [status, code, testId, text] of [
  [400, 'VALIDATION_ERROR', 'ingest-invalid', 'Lô đơn bị từ chối toàn bộ'],
  [403, 'FORBIDDEN', 'ingest-forbidden', 'order:view_create'],
  [401, 'SESSION_INVALID', 'ingest-expired', 'Phiên đăng nhập đã hết hạn'],
] as const) {
  test(`${status} ${code} has its own state with the correlation id and no server text`, async ({
    page,
  }) => {
    await serve(page, () =>
      error(status, code, [{ field: 'orders', code: 'TOO_MANY', message: SECRET }])
    );
    await sendBatch(page);
    const state =
      status === 401
        ? page.getByTestId('ingest-signed-out').or(page.getByTestId(testId))
        : page.getByTestId(testId);
    await expect(state).toContainText(status === 401 ? 'Phiên đăng nhập đã hết hạn' : text);
    if (status !== 401) await expect(state).toContainText(`corr-${status}`);
    if (status === 400) await expect(state).toContainText('orders: TOO_MANY');
    await expect(page.locator('body')).not.toContainText(SECRET);
    await expect(page.getByTestId('ingest-resend')).toHaveCount(0);
  });
}

// FEAT-SRC-02 Slice B2 (AC-SRC-02-10): a created or replayed row's order opens in place over getOrder.
const MASKED_PHONE = '091****678';
const sourceOrder = (id: string, extra: object = {}) => ({
  id,
  source_system: 'SAPO',
  source_order_code: 'DH-1',
  warehouse_id: '00000000-0000-4000-8000-0000000000d1',
  branch_id: null,
  recipient: { name: 'Nguyễn Văn A', phone: MASKED_PHONE },
  address: { line1: '***', province: 'Hà Nội', district: 'Ba Đình', ward: null, canonical: null },
  items: [{ line_no: 1, name: 'Áo', sku: null, quantity: 1 }],
  parcels: [],
  expected_cod_vnd: 150000,
  fee_payer: 'RECIPIENT',
  note: null,
  created_by: null,
  created_at: '2026-12-04T08:15:00.000Z',
  version: 1,
  pii_masked: true,
  ...extra,
});

/** Routes getOrder for every order id and records each read. */
async function serveOrders(page: Page, answer: (id: string, n: number) => object) {
  const reads: string[] = [];
  await page.route(`${ORIGIN}/api/v1/orders/*`, async (route) => {
    const req = route.request();
    if (req.method() !== 'GET') return route.fallback();
    expect(req.headers().authorization).toBe('Bearer session-token');
    const id = new URL(req.url()).pathname.split('/').pop() ?? '';
    reads.push(id);
    await route.fulfill(answer(id, reads.length));
  });
  return reads;
}
const orderOk = (id: string, extra: object = {}) =>
  json(200, { data: sourceOrder(id, extra), meta: { correlation_id: 'corr-get' } }, 'corr-get');

test('a created and a replayed row open their order in place, masked as served', async ({
  page,
}) => {
  const reads = await serveOrders(page, (id) => orderOk(id));
  await serve(page, () => ok());
  await sendBatch(page);
  await expect(page.getByTestId('ingest-open-3')).toHaveCount(0);
  await page.getByTestId('ingest-open-1').click();
  const view = page.getByTestId(`order-view-${ORDER}`);
  await expect(view).toHaveAttribute('data-state', 'shown');
  for (const text of ['DH-1', 'SAPO', 'Nguyễn Văn A', MASKED_PHONE, '***', 'Ba Đình, Hà Nội'])
    await expect(view).toContainText(text);
  await expect(view).toContainText('150.000 ₫');
  await expect(view).toContainText('corr-get');
  await expect(view.getByTestId('order-view-masked')).toContainText('pii:unmask');
  await page.getByTestId('ingest-open-2').click();
  await expect(page.getByTestId(`order-view-${OLD_ORDER}`)).toHaveAttribute('data-state', 'shown');
  expect(reads).toEqual([ORDER, OLD_ORDER]);
  await page.getByTestId('ingest-open-1').click();
  await expect(view).toHaveCount(0);

  const stored = await page.evaluate(
    () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
  );
  expect(stored).not.toContain('Nguyễn Văn A');
  expect(page.url()).not.toContain(ORDER);
  expect(await new AxeBuilder({ page }).analyze().then((r) => r.violations)).toEqual([]);
});

for (const [status, state, text] of [
  [403, 'forbidden', 'order:view'],
  [404, 'not_found', 'Không tìm thấy đơn'],
  [503, 'unavailable', 'Chưa tải được đơn'],
  [200, 'unavailable', 'Chưa tải được đơn'],
] as const) {
  test(`opening an order: ${status} is the ${state} state with the correlation id`, async ({
    page,
  }) => {
    const reads = await serveOrders(page, (id, n) =>
      n > 1
        ? orderOk(id)
        : status === 200
          ? orderOk(id, { expected_cod_vnd: 1.5 })
          : error(status, status === 404 ? 'NOT_FOUND' : 'ERROR')
    );
    await serve(page, () => ok());
    await sendBatch(page);
    await page.getByTestId('ingest-open-1').click();
    const view = page.getByTestId(`order-view-${ORDER}`);
    await expect(view).toHaveAttribute('data-state', state);
    await expect(view).toContainText(text);
    await expect(view).toContainText(status === 200 ? 'corr-get' : `corr-${status}`);
    await expect(page.locator('body')).not.toContainText(SECRET);
    if (state === 'unavailable') {
      await view.getByRole('button', { name: 'Thử lại' }).click();
      await expect(view).toHaveAttribute('data-state', 'shown');
      expect(reads).toHaveLength(2);
    } else {
      await expect(view.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
    }
  });
}

test('opening an order with an expired session signs out', async ({ page }) => {
  await serveOrders(page, () => error(401, 'SESSION_INVALID'));
  await serve(page, () => ok());
  await sendBatch(page);
  await page.getByTestId('ingest-open-1').click();
  await expect(
    page.getByTestId('ingest-signed-out').or(page.getByTestId(`order-view-${ORDER}`))
  ).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(page.locator('body')).not.toContainText(SECRET);
});
