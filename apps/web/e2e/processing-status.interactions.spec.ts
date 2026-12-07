import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator } from '@playwright/test';

// FEAT-MAT-04 Slice B2: ProcessingStatusPage runs in Chromium against stubbed
// GET /api/v1/carrier-statements/imports/{id}/waybill-processing-statuses responses.
const ORIGIN = 'http://processing-status.test';
const IMPORT_ID = '00000000-0000-4000-8000-0000000000e3';
const CARRIER_ACC_ID = '00000000-0000-4000-8000-0000000000a3';
const SHIPMENT_ID = '00000000-0000-4000-8000-000000000053';
const SECRET = 'internal pg error: waybill_processing_statuses_leak';
const STATUS_URL = `${ORIGIN}/api/v1/carrier-statements/imports/${IMPORT_ID}/waybill-processing-statuses`;

const page1Payload = {
  data: {
    import_id: IMPORT_ID,
    carrier_account_id: CARRIER_ACC_ID,
    import_status: 'STAGED',
    normalization_version: 1,
    items: [
      {
        normalized_waybill: 'GHN-PROC-001',
        status: 'MATCHED',
        first_row_number: 1,
        line_count: 1,
        matched_shipment: { id: SHIPMENT_ID, in_scope: true },
      },
      {
        normalized_waybill: 'GHN-PROC-002',
        status: 'CARRIER_ONLY',
        first_row_number: 2,
        line_count: 1,
        matched_shipment: null,
      },
    ],
    next_cursor: 'cursor_page_2',
  },
  meta: { correlation_id: 'corr-proc-p1' },
};

const page2Payload = {
  data: {
    import_id: IMPORT_ID,
    carrier_account_id: CARRIER_ACC_ID,
    import_status: 'STAGED',
    normalization_version: 1,
    items: [
      {
        normalized_waybill: 'GHN-PROC-003',
        status: 'AMBIGUOUS',
        first_row_number: 3,
        line_count: 2,
        matched_shipment: null,
      },
    ],
    next_cursor: null,
  },
  meta: { correlation_id: 'corr-proc-p2' },
};

const json = (status: number, body: object, correlation: string) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': correlation },
  body: JSON.stringify(body),
});

async function renderedLines(locator: Locator) {
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects().length;
  });
}

let script: string;
let css: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ProcessingStatusPage } from './src/features/processing-status/ProcessingStatusPage';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountProc = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><main className="p-6"><ProcessingStatusPage importId="${IMPORT_ID}" /></main></AuthProvider>);`,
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
  const tailwind = require('@tailwindcss/postcss');
  const postcss = require(
    createRequire(require.resolve('@tailwindcss/postcss')).resolve('postcss')
  );
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);\s*/m, '');
  css = (await postcss([tailwind({ base: process.cwd() })]).process(source, { from })).css;
});

let browserErrors: string[];
test.beforeEach(async ({ page }) => {
  browserErrors = [];
  page.on('pageerror', (error) => browserErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (
      message.location().url.split('?')[0] === STATUS_URL &&
      /status of 409\b/.test(message.text())
    )
      return;
    browserErrors.push(message.text());
  });
  await page.route('**/*', (route) => {
    browserErrors.push(`Unexpected request: ${route.request().method()} ${route.request().url()}`);
    return route.abort();
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Trạng thái xử lý</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.addStyleTag({ content: css });
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kế toán' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test.afterEach(() => expect(browserErrors).toEqual([]));

test('loads processing statuses with cursor pagination and passes axe', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const cursors: Array<string | null> = [];
  await page.route(`${STATUS_URL}*`, async (route) => {
    const url = new URL(route.request().url());
    const cur = url.searchParams.get('cursor');
    cursors.push(cur);
    if (cur === 'cursor_page_2') {
      await route.fulfill(json(200, page2Payload, 'corr-proc-p2'));
      return;
    }
    await route.fulfill(json(200, page1Payload, 'corr-proc-p1'));
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountProc: () => void }).mountProc());

  await expect(page.getByTestId('status-list')).toContainText('GHN-PROC-001');
  await expect(page.getByTestId('status-list')).toContainText('GHN-PROC-002');
  await expect(page.getByTestId('status-list')).toContainText('corr-proc-p1');

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);

  const first = page
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'GHN-PROC-001' }) });
  await expect(first).toHaveCSS('display', 'table-row');
  await expect(page.getByRole('columnheader')).toHaveCount(5);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await renderedLines(first.getByText(SHIPMENT_ID, { exact: true }))).toBeLessThanOrEqual(2);
  expect(
    await renderedLines(first.getByText('Hãng tính phí và Ship Dễ có đúng một vận đơn cho mã này.'))
  ).toBeLessThanOrEqual(3);
  for (const label of ['Dòng đầu', 'Số dòng', 'Vận đơn Ship Dễ']) {
    await expect(first.getByText(label, { exact: true })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: /Tải thêm/i }).press('Enter');
  await expect(page.getByTestId('status-list')).toContainText('GHN-PROC-003');
  expect(cursors).toEqual([null, 'cursor_page_2']);
});

test('shows closed 409 WAYBILL_MATCH_NOT_RUN state with correlation id and hides server text', async ({
  page,
}) => {
  await page.route(`${STATUS_URL}*`, (route) =>
    route.fulfill(
      json(
        409,
        {
          error: { code: 'WAYBILL_MATCH_NOT_RUN', message: SECRET, retryable: false },
          meta: { correlation_id: 'corr-proc-409' },
        },
        'corr-proc-409'
      )
    )
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountProc: () => void }).mountProc());

  await expect(page.locator('body')).toContainText('corr-proc-409');
  await expect(page.getByRole('link', { name: 'Mở trang ghép vận đơn' })).toHaveAttribute(
    'href',
    `/reconciliation/imports/${IMPORT_ID}/waybill-matches`
  );
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('filters by processing status and restarts at page one when the filter changes', async ({
  page,
}) => {
  const requests: Array<[string | null, string | null]> = [];
  await page.route(`${STATUS_URL}*`, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const status = params.get('status');
    const cursor = params.get('cursor');
    requests.push([status, cursor]);
    expect(route.request().method()).toBe('GET');
    expect(route.request().postData()).toBeNull();
    const data = !status
      ? page1Payload.data
      : {
          ...page1Payload.data,
          items: cursor || status !== 'MATCHED' ? [] : [page1Payload.data.items[0]],
          next_cursor: status === 'MATCHED' && !cursor ? 'matched_page_2' : null,
        };
    await route.fulfill(json(200, { data, meta: page1Payload.meta }, 'corr-proc-filter'));
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountProc: () => void }).mountProc());

  const filter = page.getByRole('combobox', { name: 'Trạng thái vận đơn' });
  await expect(page.getByTestId('status-list')).toContainText('GHN-PROC-002');
  await filter.selectOption('MATCHED');
  await expect(page.getByTestId('status-list')).toContainText('GHN-PROC-001');
  await expect(page.getByTestId('status-list')).not.toContainText('GHN-PROC-002');
  await page.getByRole('button', { name: 'Tải thêm' }).click();
  await expect(page.getByRole('button', { name: 'Tải thêm' })).toHaveCount(0);
  await filter.selectOption('AMBIGUOUS');
  await expect(page.getByTestId('status-empty')).toHaveText(
    'Không có vận đơn nào ở trạng thái đã chọn.'
  );
  await filter.selectOption('');
  await expect(page.getByTestId('status-list')).toContainText('GHN-PROC-002');
  expect(requests).toEqual([
    [null, null],
    ['MATCHED', null],
    ['MATCHED', 'matched_page_2'],
    ['AMBIGUOUS', null],
    [null, null],
  ]);
});
