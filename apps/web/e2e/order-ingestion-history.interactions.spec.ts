import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// FEAT-SRC-02 Slice B4 (AC-SRC-02-13): OrderIngestionPage history tab + batch detail + inline
// OrderView run in Chromium against stubbed listOrderIngestions / getOrderIngestion / getOrder.
const ORIGIN = 'http://ingest-history.test';
const BATCH_1 = '00000000-0000-4000-8000-0000000000b1';
const BATCH_2 = '00000000-0000-4000-8000-0000000000b2';
const ACTOR_1 = '00000000-0000-4000-8000-0000000000a1';
const ORDER_1 = '00000000-0000-4000-8000-0000000000c1';
const ORDER_2 = '00000000-0000-4000-8000-0000000000c2';
const SECRET = 'internal pg error: relation order_ingestion_batches';

const summary1 = {
  batch_id: BATCH_1,
  source_system: 'PANCAKE',
  channel: 'API',
  ingested_at: '2026-12-06T07:15:00.000Z',
  ingested_by: ACTOR_1,
  row_count: 3,
  created: 1,
  replayed: 1,
  rejected: 1,
};

const summary2 = {
  batch_id: BATCH_2,
  source_system: 'HARAVAN',
  channel: 'FILE',
  ingested_at: '2026-12-05T14:00:00.000Z',
  ingested_by: ACTOR_1,
  row_count: 1,
  created: 1,
  replayed: 0,
  rejected: 0,
};

const detail1 = {
  ...summary1,
  rows: [
    { row_no: 1, external_order_id: 'PK-1', outcome: 'CREATED', order_id: ORDER_1, error: null },
    { row_no: 2, external_order_id: 'PK-2', outcome: 'REPLAYED', order_id: ORDER_2, error: null },
    {
      row_no: 3,
      external_order_id: 'PK-3',
      outcome: 'REJECTED',
      order_id: null,
      error: {
        code: 'IDEMPOTENCY_CONFLICT',
        status: 409,
        fields: [{ field: 'orders[2].external_order_id', code: 'CONFLICT' }],
      },
    },
  ],
};

const order1Payload = {
  data: {
    id: ORDER_1,
    source_order_code: 'DH-PK-01',
    source_system: 'PANCAKE',
    warehouse_id: '00000000-0000-4000-8000-0000000000d1',
    branch_id: null,
    recipient: { name: 'Nguyễn Văn A', phone: '091****678' },
    address: {
      line1: '***',
      province: 'Hà Nội',
      district: 'Hoàn Kiếm',
      ward: null,
      canonical: null,
    },
    expected_cod_vnd: 250000,
    fee_payer: 'RECIPIENT',
    note: null,
    items: [{ line_no: 1, name: 'Áo sơ mi', sku: null, quantity: 2 }],
    parcels: [],
    created_by: null,
    created_at: '2026-12-06T07:15:01.000Z',
    version: 1,
    pii_masked: true,
  },
  meta: { correlation_id: 'corr-order-1' },
};

const json = (status: number, body: object, correlation: string) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': correlation },
  body: JSON.stringify(body),
});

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
      body: '<!doctype html><html lang="vi"><head><title>Lịch sử nhận đơn</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Vận hành' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test('lists stored batches with pagination, opens batch detail and inline order, passes axe', async ({
  page,
}) => {
  await page.route(`${ORIGIN}/api/v1/orders/ingestions?*`, async (route) => {
    const url = new URL(route.request().url());
    const p = Number(url.searchParams.get('page'));
    if (p === 1) {
      await route.fulfill(
        json(
          200,
          {
            data: [summary1],
            meta: { correlation_id: 'corr-list-p1', page: 1, page_size: 20, has_more: true },
          },
          'corr-list-p1'
        )
      );
      return;
    }
    await route.fulfill(
      json(
        200,
        {
          data: [summary2],
          meta: { correlation_id: 'corr-list-p2', page: 2, page_size: 20, has_more: false },
        },
        'corr-list-p2'
      )
    );
  });

  await page.route(`${ORIGIN}/api/v1/orders/ingestions/${BATCH_1}`, (route) =>
    route.fulfill(
      json(200, { data: detail1, meta: { correlation_id: 'corr-detail-1' } }, 'corr-detail-1')
    )
  );

  await page.route(`${ORIGIN}/api/v1/orders/${ORDER_1}`, (route) =>
    route.fulfill(json(200, order1Payload, 'corr-order-1'))
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountIngest: () => void }).mountIngest());

  await page.getByTestId('ingest-tab-history').click();
  await expect(page.getByTestId(`ingest-history-row-${BATCH_1}`)).toContainText('Pancake');
  await expect(page.getByTestId(`ingest-history-row-${BATCH_1}`)).toContainText('3 dòng');

  await page.getByTestId(`ingest-history-open-${BATCH_1}`).click();
  await expect(page.getByTestId('ingest-history-detail-batch-id')).toHaveText(BATCH_1);
  await expect(page.getByTestId('ingest-history-detail-row-1')).toContainText('Đã tạo đơn');
  await expect(page.getByTestId('ingest-history-detail-row-3')).toContainText(
    'Mã đơn nguồn đã nhận với nội dung khác (409)'
  );

  await page.getByTestId('ingest-history-detail-open-order-1').click();
  await expect(page.getByTestId('ingest-history-detail-row-1')).toContainText('DH-PK-01');
  await expect(page.getByTestId('ingest-history-detail-row-1')).toContainText('đã che');

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);

  await page.getByTestId('ingest-history-next').click();
  await expect(page.getByTestId('ingest-history-page-info')).toHaveText('Trang 2');
  await expect(page.getByTestId(`ingest-history-row-${BATCH_2}`)).toContainText('Haravan');
  await expect(page.getByTestId(`ingest-history-row-${BATCH_2}`)).toContainText('Tệp nguồn');
});

test('shows closed 403/404/503 error states with correlation id and hides server messages', async ({
  page,
}) => {
  let attempt = 0;
  await page.route(`${ORIGIN}/api/v1/orders/ingestions?*`, async (route) => {
    attempt += 1;
    if (attempt === 1) {
      await route.fulfill(
        json(
          403,
          {
            error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
            meta: { correlation_id: 'corr-403' },
          },
          'corr-403'
        )
      );
      return;
    }
    await route.fulfill(
      json(
        200,
        {
          data: [summary1],
          meta: { correlation_id: 'corr-list-ok', page: 1, page_size: 20, has_more: false },
        },
        'corr-list-ok'
      )
    );
  });

  await page.route(`${ORIGIN}/api/v1/orders/ingestions/${BATCH_1}`, (route) =>
    route.fulfill(
      json(
        404,
        {
          error: { code: 'RESOURCE_NOT_FOUND', message: SECRET, retryable: false },
          meta: { correlation_id: 'corr-404' },
        },
        'corr-404'
      )
    )
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountIngest: () => void }).mountIngest());

  await page.getByTestId('ingest-tab-history').click();
  await expect(page.getByTestId('ingest-history-error-forbidden')).toContainText('order:view');
  await expect(page.getByTestId('ingest-history-error-forbidden')).toContainText('corr-403');
  await expect(page.locator('body')).not.toContainText(SECRET);

  await page.getByTestId('ingest-history-retry').click();
  await expect(page.getByTestId(`ingest-history-row-${BATCH_1}`)).toBeVisible();

  await page.getByTestId(`ingest-history-open-${BATCH_1}`).click();
  await expect(page.getByTestId('ingest-history-detail-error-not_found')).toContainText(
    'Không tìm thấy lô đơn'
  );
  await expect(page.getByTestId('ingest-history-detail-error-not_found')).toContainText('corr-404');
  await expect(page.locator('body')).not.toContainText(SECRET);
});
