import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { allow, failure, ORIGIN, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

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
    expect(route.request().headers().authorization).toBe('Bearer session-token');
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

  await expect(page.getByText('Vừa mở hồ sơ ngoại lệ mới')).toBeVisible();
  await expect(page.getByText(CASE_ID)).toBeVisible();
  await expect(page.getByText('2026-12-05T14:00:00.000Z')).toBeVisible();
  expect(receivedBody).toBeNull();
  expect(receivedContentType).toBeUndefined();

  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();
  await expect(page.getByText('Đã có hồ sơ ngoại lệ trước đó (idempotent)')).toBeVisible();

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serveTracking(page);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });
  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();

  await expect(page.getByText(/shipment:track_exceptions/i)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serveTracking(page);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });
  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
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
