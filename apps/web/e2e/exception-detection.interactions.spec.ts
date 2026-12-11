import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import {
  LEDGER_SESSION_ID,
  allow,
  failure,
  ORIGIN,
  registerLedgerHarness,
  SECRET,
  serve,
} from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const CASE_ID = '22222222-2222-4222-8222-222222222222';
const API_MATCH = new RegExp(`/api/v1/shipments/${SHIPMENT_ID}/exception-detection$`);

/**
 * FEAT-SHP-06 follow-up (09/12): the page reads the shipment's tracking before it shows the run
 * form (AC-EXC-01-06 sets no rule on reads before the run). Routes that read and returns the
 * number of reads; `status` 404 means the shipment does not exist.
 */
async function serveTracking(page: Page, status = 200) {
  const reads: string[] = [];
  await page.route(`${ORIGIN}/api/v1/shipments/${SHIPMENT_ID}/tracking`, (route) => {
    reads.push(route.request().method());
    expect(route.request().headers().authorization).toBeUndefined();
    expect(route.request().headers()['x-shipde-session']).toBe(LEDGER_SESSION_ID);
    return status === 200
      ? route.fulfill({
          json: {
            data: {
              shipment_id: SHIPMENT_ID,
              order_id: '33333333-3333-4333-8333-333333333333',
              carrier_code: 'GHN',
              tracking_code: 'GHN123',
              current_status: 'PICKING',
              current_status_source: 'SHIPMENT_RECORD',
              current_status_at: null,
              recorded_status: 'PICKING',
              freshness: { state: 'NO_EVENTS', last_received_at: null, stale_after_hours: 24 },
              events: [],
              events_total: 0,
              events_truncated: false,
            },
            meta: { correlation_id: 'corr-tracking', evaluated_at: '2026-12-06T01:40:00.000Z' },
          },
        })
      : route.fulfill(failure(status, 'RESOURCE_NOT_FOUND'));
  });
  return reads;
}

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ExceptionDetectionPanel } from './src/features/exception-detection/ExceptionDetectionPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/shipments/${SHIPMENT_ID}/exception-detection');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><ExceptionDetectionPanel shipmentId="${SHIPMENT_ID}" /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

let appCss: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url.*;$/gm, '');
  appCss = (await postcss([tailwind({ base: process.cwd() })]).process(source, { from })).css;
});
test.beforeEach(async ({ page }) => {
  await page.addStyleTag({ content: appCss });
});

test('runs body-free exception detection, renders opened and idempotent case states, and passes axe', async ({
  page,
}) => {
  let runCount = 0;
  let receivedBody: string | null = 'UNSET';
  let receivedContentType: string | undefined;

  const reads = await serveTracking(page);
  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      expect(req.method()).toBe('POST');
      receivedBody = req.postData();
      receivedContentType = req.headers()['content-type'];
      runCount += 1;
      return {
        status: 200,
        json: {
          data: {
            shipment_id: SHIPMENT_ID,
            basis_status: 'PICKING',
            basis_occurred_at: '2026-12-04T08:00:00.000Z',
            case: {
              id: CASE_ID,
              exception_type: 'PICKUP_DELAY',
              status: 'OPEN',
              deadline_at: '2026-12-05T14:00:00.000Z',
              created_at: '2026-12-06T01:40:00.000Z',
            },
            opened: runCount === 1,
          },
          meta: {
            correlation_id: `corr-exc-${runCount}`,
            evaluated_at: '2026-12-06T01:40:00.000Z',
          },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();
  expect(reads).toEqual(['GET']);

  await expect(
    page.getByRole('heading', { level: 1, name: 'Rà soát ngoại lệ vận đơn' })
  ).toBeVisible();
  const main = page.locator('main');
  await expect(main.locator('.page-header-icon')).toBeVisible();
  await expect(main.locator('.btn-primary')).toHaveCount(1);
  const outcome = page.getByRole('group', { name: 'Hồ sơ ngoại lệ: 1' });
  await expect(outcome).toHaveAttribute('data-tone', 'warn');
  await expect(outcome.getByText('Vừa mở hồ sơ ngoại lệ mới')).toBeVisible();
  const result = page.getByRole('region', { name: 'Kết quả rà soát ngoại lệ' });
  await expect(result.getByText('Đang lấy hàng', { exact: true })).toHaveAttribute(
    'data-tone',
    'info'
  );
  await expect(result.getByText('Đang mở', { exact: true })).toHaveAttribute('data-tone', 'warn');
  await expect(result.getByText('15:00 04/12/2026', { exact: true })).toHaveAttribute(
    'datetime',
    '2026-12-04T08:00:00.000Z'
  );
  await expect(result.getByText('21:00 05/12/2026', { exact: true })).toHaveAttribute(
    'datetime',
    '2026-12-05T14:00:00.000Z'
  );
  await expect(main.getByText(SHIPMENT_ID, { exact: true })).toHaveCount(0);
  await expect(main).not.toContainText(/PICKING|PICKUP_DELAY|occurred_at|idempotent/);
  await expect(result.getByText(CASE_ID, { exact: true })).toBeHidden();
  await expect(result.getByText('corr-exc-1', { exact: true })).toBeHidden();
  await result.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(result.getByText(CASE_ID, { exact: true })).toBeVisible();
  await expect(result.getByText('corr-exc-1', { exact: true })).toBeVisible();
  expect(receivedBody).toBeNull();
  expect(receivedContentType).toBeUndefined();

  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();
  await expect(outcome.getByText('Đã có hồ sơ ngoại lệ trước đó')).toBeVisible();
  expect(runCount).toBe(2);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(result).toBeVisible();
  const [tileBox, resultBox] = await Promise.all([outcome.boundingBox(), result.boundingBox()]);
  expect(tileBox!.y + tileBox!.height).toBeLessThanOrEqual(resultBox!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serveTracking(page);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });
  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();

  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden.getByRole('status').getByRole('heading')).toHaveText(
    'Bạn không có quyền rà soát ngoại lệ'
  );
  await expect(forbidden).toContainText(
    'Tài khoản cần quyền theo dõi ngoại lệ và phải thuộc một cửa hàng.'
  );
  await expect(
    forbidden.getByRole('link', { name: 'Hộp công việc xử lý ngoại lệ' })
  ).toHaveAttribute('href', '/exceptions');
  await expect(forbidden.getByText('corr-403', { exact: true })).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(forbidden.getByText('corr-403', { exact: true })).toBeVisible();
  await expect(page.locator('main').getByText(/shipment:track_exceptions/i)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serveTracking(page);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });
  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();

  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toBeVisible();
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('an unknown shipment shows the not-found state and never offers the run', async ({ page }) => {
  allow(page, 404);
  const reads = await serveTracking(page, 404);
  let runs = 0;
  await serve(
    page,
    () => {
      runs += 1;
      return failure(500, 'INTERNAL');
    },
    { match: API_MATCH }
  );

  const panel = page.getByTestId('state-record-not-found');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Về hộp công việc ngoại lệ' })).toHaveAttribute(
    'href',
    '/exceptions'
  );
  await expect(page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' })).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect(reads).toEqual(['GET']);
  expect(runs).toBe(0);
});

test('a failed run keeps retry available and recovery shows a neutral zero result', async ({
  page,
}) => {
  allow(page, 500);
  await serveTracking(page);
  let attempts = 0;
  await serve(
    page,
    () =>
      ++attempts === 1
        ? failure(500, 'INTERNAL')
        : {
            json: {
              data: {
                shipment_id: SHIPMENT_ID,
                basis_status: null,
                basis_occurred_at: null,
                case: null,
                opened: false,
              },
              meta: { correlation_id: 'corr-no-case', evaluated_at: '2026-12-06T01:40:00.000Z' },
            },
          },
    { match: API_MATCH }
  );

  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();
  const error = page.getByTestId('state-error');
  await expect(error.getByRole('alert')).toContainText('Không thể chạy rà soát ngoại lệ');
  await expect(error.getByText('corr-500', { exact: true })).toBeHidden();
  await error.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(error.getByText('corr-500', { exact: true })).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await error.getByRole('button', { name: 'Thử lại', exact: true }).click();
  const zero = page.getByRole('group', { name: 'Hồ sơ ngoại lệ: 0' });
  await expect(zero).toHaveAttribute('data-tone', 'neutral');
  await expect(zero).toContainText('Không phát sinh ngoại lệ');
  await expect(page.getByRole('status').filter({ hasText: 'Chưa cần mở hồ sơ' })).toBeVisible();
  await expect(error).toHaveCount(0);
  expect(attempts).toBe(2);
});

test('a 404 from detection remains distinct from the tracking gate', async ({ page }) => {
  allow(page, 404);
  const reads = await serveTracking(page);
  await serve(page, () => failure(404, 'RESOURCE_NOT_FOUND'), { match: API_MATCH });

  const run = page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' });
  await run.click();
  const notice = page.getByRole('alert').filter({ hasText: 'Không tìm thấy vận đơn' });
  await expect(notice).toContainText(
    'Vận đơn không có trong phạm vi kho hoặc chi nhánh bạn được truy cập.'
  );
  await expect(page.getByTestId('state-record-not-found')).toHaveCount(0);
  await expect(run).toBeEnabled();
  await expect(page.getByText('corr-404', { exact: true })).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText('corr-404', { exact: true })).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect(reads).toEqual(['GET']);
});
