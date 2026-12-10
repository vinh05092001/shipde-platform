import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// FEAT-SRC-02 Slice B5 (AC-SRC-02-15): OrderFileIngestionPanel on /orders/ingestions runs in
// Chromium against stubbed POST /api/v1/orders/ingestions/files answers.
const ORIGIN = 'http://ingest-file.test';
const ENDPOINT = `${ORIGIN}/api/v1/orders/ingestions/files`;
const BATCH_ID = '00000000-0000-4000-8000-0000000000b1';
const RAW_ID = '00000000-0000-4000-8000-0000000000f1';
const ORDER_1 = '00000000-0000-4000-8000-0000000000c1';
const SECRET = 'internal pg error: raw_source_files_pkey';

const SAMPLE_ROWS = [
  { source_row: 1, external_order_id: 'PK-1', order: { source_order_code: 'DH-1' } },
  { source_row: 2, external_order_id: 'PK-2', order: { source_order_code: 'DH-2' } },
];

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
      body: '<!doctype html><html lang="vi"><head><title>Nhận đơn từ tệp</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Vận hành' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test('submits stored file rows, shows source_row lineage & SOURCE_ROW_CONFLICT, passes axe', async ({
  page,
}) => {
  const sent: unknown[] = [];
  await page.route(ENDPOINT, async (route) => {
    expect(route.request().method()).toBe('POST');
    sent.push(route.request().postDataJSON());
    await route.fulfill(
      json(
        200,
        {
          data: {
            batch_id: BATCH_ID,
            source_system: 'SAPO',
            raw_import_id: RAW_ID,
            created: 1,
            replayed: 0,
            rejected: 1,
            rows: [
              {
                row_no: 1,
                source_row: 1,
                external_order_id: 'PK-1',
                outcome: 'CREATED',
                order_id: ORDER_1,
                error: null,
              },
              {
                row_no: 2,
                source_row: 2,
                external_order_id: 'PK-2',
                outcome: 'REJECTED',
                order_id: null,
                error: {
                  code: 'SOURCE_ROW_CONFLICT',
                  status: 409,
                  message: SECRET,
                  fields: [{ field: 'orders[1].source_row', code: 'CONFLICT', message: SECRET }],
                },
              },
            ],
          },
          meta: { correlation_id: 'corr-file-200' },
        },
        'corr-file-200'
      )
    );
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountIngest: () => void }).mountIngest());

  await page.getByTestId('ingest-tab-file').click();
  await page.getByLabel('Nguồn đơn').selectOption('SAPO');
  await page.getByLabel('Mã tệp nguồn', { exact: true }).fill(RAW_ID);
  await page
    .getByLabel('Danh sách dòng đơn từ tệp', { exact: true })
    .fill(JSON.stringify(SAMPLE_ROWS));
  await page.getByTestId('file-ingest-send').click();

  await expect(page.getByTestId('file-ingest-batch-id')).toHaveText(BATCH_ID);
  await expect(page.getByTestId('file-ingest-raw-import-id')).toHaveText(RAW_ID);
  await expect(page.getByTestId('file-ingest-row-1')).toContainText('Đã tạo đơn');
  await expect(page.getByTestId('file-ingest-row-2')).toContainText(
    'Số dòng tệp đã gắn với mã đơn nguồn khác (409)'
  );
  await expect(page.getByTestId('file-ingest-row-2')).toContainText(
    'Số dòng trong tệp nguồn: Thông tin bị trùng'
  );
  // Exclude only the editable JSON fixture, not the surrounding UI copy or the result.
  await expect
    .poll(() =>
      page.locator('body').evaluate((body) => {
        const copy = body.cloneNode(true) as HTMLElement;
        for (const node of copy.querySelectorAll('#file-ingest-json, script, style')) node.remove();
        return copy.textContent ?? '';
      })
    )
    .not.toMatch(/SOURCE_ORDER|SOURCE_ROW_CONFLICT|source_row|raw_import_id/);
  await expect(page.locator('body')).not.toContainText(SECRET);
  expect(sent).toEqual([{ source_system: 'SAPO', raw_import_id: RAW_ID, orders: SAMPLE_ROWS }]);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows closed 404 RAW_IMPORT_NOT_FOUND state with correlation id and hides server text', async ({
  page,
}) => {
  await page.route(ENDPOINT, (route) =>
    route.fulfill(
      json(
        404,
        {
          error: { code: 'RAW_IMPORT_NOT_FOUND', message: SECRET, retryable: false },
          meta: { correlation_id: 'corr-raw-404' },
        },
        'corr-raw-404'
      )
    )
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountIngest: () => void }).mountIngest());

  await page.getByTestId('ingest-tab-file').click();
  await page.getByLabel('Mã tệp nguồn', { exact: true }).fill(RAW_ID);
  await page
    .getByLabel('Danh sách dòng đơn từ tệp', { exact: true })
    .fill(JSON.stringify(SAMPLE_ROWS));
  await page.getByTestId('file-ingest-send').click();

  await expect(page.getByTestId('file-ingest-error-raw_import_not_found')).toContainText(
    'corr-raw-404'
  );
  await expect(page.locator('body')).not.toContainText(SECRET);
});
