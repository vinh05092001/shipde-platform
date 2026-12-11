import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { accountLabel, accountOptions } from './settlement-periods-fixtures';

// FEAT-BAT-01 Slice B2: SettlementBatchesScreen runs in Chromium against stubbed
// GET /audit-periods, /settlement-batches, and /waybills responses.
const ORIGIN = 'http://settlement-batches.test';
const PERIOD_ID = '00000000-0000-4000-8000-0000000000a1';
const BATCH_ID = '00000000-0000-4000-8000-0000000000b1';
const CARRIER_ACC_ID = '00000000-0000-4000-8000-0000000000c1';
const ACTOR_ID = '00000000-0000-4000-8000-000000000011';
const LINE_ID = '00000000-0000-4000-8000-0000000000d1';
const SECRET = 'internal pg error: settlement_batches_secret_leak';

const period = {
  id: PERIOD_ID,
  carrier_account_id: CARRIER_ACC_ID,
  period_start: '2026-11-01',
  period_end: '2026-11-30',
  status: 'OPEN',
  closed_at: null,
  closed_by: null,
  created_by: ACTOR_ID,
  created_at: '2026-11-01T00:00:00.000Z',
};

const batch = {
  id: BATCH_ID,
  period_id: PERIOD_ID,
  carrier_account_id: CARRIER_ACC_ID,
  external_batch_ref: 'GHN-BATCH-202611',
  carrier_reported_amount_vnd: 500000,
  carrier_reported_waybill_count: 1,
  carrier_transfer_status: 'REPORTED',
  carrier_reported_on: '2026-11-15',
  bank_status: 'MATCHED_FULL',
  bank_received_amount_vnd: 500000,
  bank_observed_amount_vnd: null,
  bank_observation_version: 0,
  created_at: '2026-11-15T04:00:00.000Z',
  updated_at: '2026-11-15T05:00:00.000Z',
};

const periodTotals = {
  batch_count: 1,
  carrier_reported_amount_vnd: 500000,
  carrier_reported_waybill_count: 1,
  batches_without_waybill_count: 0,
  bank_received_amount_vnd: 500000,
  batches_without_bank_data: 0,
};

const waybillLine = {
  id: LINE_ID,
  row_number: 1,
  waybill: 'GHN-WB-001',
  cod_vnd: 530000,
  fee_total_vnd: 30000,
  net_vnd: 500000,
};

const waybillTotals = {
  line_count: 1,
  cod_vnd: 530000,
  fee_total_vnd: 30000,
  net_vnd: 500000,
  carrier_reported_amount_vnd: 500000,
  difference_vnd: 0,
  control_status: 'MATCHED',
  carrier_reported_waybill_count: 1,
  waybill_count_status: 'MATCHED',
};

const json = (status: number, body: object, correlation: string) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': correlation },
  body: JSON.stringify(body),
});

let script: string;
let css: string;
const tableSizes = [
  { width: 1440, height: 920 },
  { width: 390, height: 844 },
];
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { SettlementBatchesScreen } from './src/features/settlement-batches/SettlementBatchesScreen';
      window.mountBatches = () => createRoot(document.getElementById('root')).render(
        <main className="console-page console-stack"><h1>Lô đối soát hãng</h1><SettlementBatchesScreen token="session-token" onSession={() => {}} /></main>);`,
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
  const from = resolve('src/app/globals.css');
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  css = (await postcss([tailwind()]).process(await readFile(from, 'utf8'), { from })).css;
});

test.beforeEach(async ({ page }) => {
  await page.route(`${ORIGIN}/api/v1/carrier-accounts/options?*`, (route) =>
    route.fulfill({ json: accountOptions })
  );
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Lô đối soát</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.addStyleTag({ content: css });
});

test('lists periods, renders batches with control totals, opens batch waybills, passes axe', async ({
  page,
}) => {
  await page.route(`${ORIGIN}/api/v1/audit-periods?*`, (route) =>
    route.fulfill(
      json(
        200,
        {
          data: [period],
          meta: { correlation_id: 'corr-periods-ok', page: 1, page_size: 200 },
        },
        'corr-periods-ok'
      )
    )
  );
  await page.route(`${ORIGIN}/api/v1/audit-periods/${PERIOD_ID}/settlement-batches?*`, (route) =>
    route.fulfill(
      json(
        200,
        {
          data: [batch],
          totals: periodTotals,
          meta: { correlation_id: 'corr-batches-ok', page: 1, page_size: 50 },
        },
        'corr-batches-ok'
      )
    )
  );
  await page.route(
    `${ORIGIN}/api/v1/audit-periods/${PERIOD_ID}/settlement-batches/${BATCH_ID}/waybills?*`,
    (route) =>
      route.fulfill(
        json(
          200,
          {
            data: [waybillLine],
            totals: waybillTotals,
            meta: { correlation_id: 'corr-waybills-ok', page: 1, page_size: 50 },
          },
          'corr-waybills-ok'
        )
      )
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountBatches: () => void }).mountBatches());

  const select = page.getByLabel('Kỳ đối soát', { exact: true });
  await expect(select.locator('option').nth(1)).toHaveText(
    `01/11/2026 – 30/11/2026 · ${accountLabel} · Đang mở`
  );
  await expect(page.getByText(CARRIER_ACC_ID.slice(0, 8), { exact: false })).toHaveCount(0);
  await select.selectOption(PERIOD_ID);
  await expect(page.locator('body')).toContainText('GHN-BATCH-202611');
  const batchDetails = page
    .getByRole('region', { name: 'Danh sách lô đối soát' })
    .locator('details');
  await expect(batchDetails.getByText('corr-batches-ok', { exact: true })).toBeHidden();
  await batchDetails.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(batchDetails.getByText('corr-batches-ok', { exact: true })).toBeVisible();

  const openBatch = page.getByRole('button', { name: 'Xem vận đơn của lô GHN-BATCH-202611' });
  await expect(openBatch).toHaveAttribute('aria-pressed', 'false');
  await openBatch.focus();
  await expect(openBatch).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(openBatch).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('body')).toContainText('GHN-WB-001');
  const waybillDetails = page
    .getByRole('region', { name: 'Danh sách vận đơn của lô' })
    .locator('details');
  await expect(waybillDetails.getByText('corr-waybills-ok', { exact: true })).toBeHidden();
  await waybillDetails.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(waybillDetails.getByText('corr-waybills-ok', { exact: true })).toBeVisible();

  for (const viewport of tableSizes) {
    await page.setViewportSize(viewport);
    for (const row of [
      page.getByTestId(`batch-row-${BATCH_ID}`),
      page.getByTestId(`waybill-${LINE_ID}`),
    ]) {
      await expect(row).toHaveCSS('display', viewport.width === 390 ? 'block' : 'table-row');
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  }
});

test('renders closed 403 forbidden error state without leaking server messages', async ({
  page,
}) => {
  await page.route(`${ORIGIN}/api/v1/audit-periods?*`, (route) =>
    route.fulfill(
      json(
        403,
        {
          error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
          meta: { correlation_id: 'corr-batches-403' },
        },
        'corr-batches-403'
      )
    )
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountBatches: () => void }).mountBatches());

  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden.getByRole('link', { name: 'Về trang chủ' })).toHaveAttribute('href', '/');
  await expect(forbidden.getByRole('button', { name: 'Kiểm tra lại quyền' })).toBeEnabled();
  await expect(forbidden.getByRole('status')).toContainText(
    'Bạn không có quyền xem nội dung này (403)'
  );
  const lookup = forbidden.getByText('corr-batches-403', { exact: true });
  await expect(lookup).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(lookup).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('account options failure falls back to a short reference without blocking period selection', async ({
  page,
}) => {
  await page.route(`${ORIGIN}/api/v1/carrier-accounts/options?*`, (route) =>
    route.fulfill(json(503, { error: { message: SECRET } }, 'corr-account-down'))
  );
  await page.route(`${ORIGIN}/api/v1/audit-periods?*`, (route) =>
    route.fulfill(
      json(
        200,
        {
          data: [period],
          meta: { correlation_id: 'corr-periods-ok', page: 1, page_size: 200 },
        },
        'corr-periods-ok'
      )
    )
  );
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountBatches: () => void }).mountBatches());
  const select = page.getByLabel('Kỳ đối soát', { exact: true });
  await expect(select.locator('option').nth(1)).toHaveText(
    '01/11/2026 – 30/11/2026 · Tài khoản hãng · …0000c1 · Đang mở'
  );
  await expect(select).toBeEnabled();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
