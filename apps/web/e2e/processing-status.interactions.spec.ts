import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// FEAT-MAT-04 Slice B2: ProcessingStatusPage runs in Chromium against stubbed
// GET /api/v1/carrier-statements/imports/{id}/waybill-processing-statuses responses.
const ORIGIN = 'http://processing-status.test';
const IMPORT_ID = '00000000-0000-4000-8000-0000000000e3';
const CARRIER_ACC_ID = '00000000-0000-4000-8000-0000000000a3';
const SHIPMENT_ID = '00000000-0000-4000-8000-000000000053';
const SECRET = 'internal pg error: waybill_processing_statuses_leak';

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

let script: string;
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
        <AuthProvider><main><ProcessingStatusPage importId="${IMPORT_ID}" /></main></AuthProvider>);`,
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
      body: '<!doctype html><html lang="vi"><head><title>Trạng thái xử lý</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kế toán' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test('loads processing statuses with cursor pagination and passes axe', async ({ page }) => {
  const cursors: Array<string | null> = [];
  await page.route(
    `${ORIGIN}/api/v1/carrier-statements/imports/${IMPORT_ID}/waybill-processing-statuses*`,
    async (route) => {
      const url = new URL(route.request().url());
      const cur = url.searchParams.get('cursor');
      cursors.push(cur);
      if (cur === 'cursor_page_2') {
        await route.fulfill(json(200, page2Payload, 'corr-proc-p2'));
        return;
      }
      await route.fulfill(json(200, page1Payload, 'corr-proc-p1'));
    }
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountProc: () => void }).mountProc());

  await expect(page.getByTestId('status-list')).toContainText('GHN-PROC-001');
  await expect(page.getByTestId('status-list')).toContainText('GHN-PROC-002');
  await expect(page.getByTestId('status-list')).toContainText('corr-proc-p1');

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);

  await page.getByRole('button', { name: /Tải thêm/i }).click();
  await expect(page.getByTestId('status-list')).toContainText('GHN-PROC-003');
  expect(cursors).toEqual([null, 'cursor_page_2']);
});

test('shows closed 409 WAYBILL_MATCH_NOT_RUN state with correlation id and hides server text', async ({
  page,
}) => {
  await page.route(
    `${ORIGIN}/api/v1/carrier-statements/imports/${IMPORT_ID}/waybill-processing-statuses*`,
    (route) =>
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
  await expect(page.locator('body')).not.toContainText(SECRET);
});
