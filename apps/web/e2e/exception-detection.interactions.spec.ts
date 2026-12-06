import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const CASE_ID = '22222222-2222-4222-8222-222222222222';
const API_MATCH = new RegExp(`/api/v1/shipments/${SHIPMENT_ID}/exception-detection$`);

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
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });
  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();

  await expect(page.getByText(/shipment:track_exceptions/i)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });
  await page.getByRole('button', { name: 'Chạy kiểm tra ngoại lệ' }).click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
