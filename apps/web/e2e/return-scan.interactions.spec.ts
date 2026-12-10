import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { ReturnScanReceipt } from '@shipde/contracts';
import { RETURN_SCANS_PATH } from '../src/features/return-scans/return-scan-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const REC_ID = '11111111-2222-4333-8444-555555555555';
const SHIP_ID = '22222222-3333-4444-8555-666666666666';
const ORDER_ID = '33333333-4444-4555-8666-777777777777';
const USER_ID = '44444444-5555-4666-8777-888888888888';

// The shell role holds the return-scan permission; the page is gated on it (UI QA 10/12).
const options = {
  list: RETURN_SCANS_PATH,
  at: '/returns/scan',
  permissions: ['shipment:receive_return'],
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import ReturnScanPage from './src/app/returns/scan/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ReturnScanPage /></AppShell></AuthProvider>);
  };
`);

function makeReceipt(): ReturnScanReceipt {
  return {
    id: REC_ID,
    shipment_id: SHIP_ID,
    order_id: ORDER_ID,
    waybill: 'GHN001234',
    carrier_code: 'GHN',
    status: 'SCANNED',
    received_at: '2026-12-05T10:00:00.000Z',
    received_by: USER_ID,
    device_scanned_at: '2026-12-05T09:59:55.000Z',
  };
}

test('scans waybill with Idempotency-Key, lists receipt with next-step links and passes a11y', async ({
  page,
}) => {
  const calls: { body: unknown; key: string | undefined }[] = [];

  await serve(
    page,
    (_url, route) => {
      calls.push({
        body: route.request().postDataJSON(),
        key: route.request().headers()['idempotency-key'],
      });
      return {
        status: 201,
        json: { data: makeReceipt(), meta: { correlation_id: 'scan-ok' } },
      };
    },
    options
  );

  const submit = page.getByRole('button', { name: 'Xác nhận nhập hoàn' });
  await expect(submit).toBeDisabled();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel('Mã vận đơn hoàn').fill('ghn001234');
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(page.getByTestId('scan-feedback-success')).toContainText('GHN001234');
  await expect(page.getByRole('row', { name: /GHN001234/ })).toBeVisible();
  expect(calls.length).toBe(1);
  expect((calls[0].body as { waybill: string }).waybill).toBe('GHN001234');
  expect(calls[0].key?.length).toBeGreaterThanOrEqual(16);
   await page.setViewportSize({ width: 390, height: 844 });
   const receiptRow = page.getByRole('row', { name: /GHN001234/ });
   await expect(receiptRow.getByRole('link', { name: 'Kiểm tra tình trạng' })).toHaveAttribute(
     'href',
     `/returns/scans/${REC_ID}/condition`
   );
   const custody = receiptRow.getByRole('link', { name: 'Chuỗi lưu giữ' });
   await expect(custody).toHaveAttribute('href', `/returns/${REC_ID}/custody`);
   await custody.focus();
   await expect(custody).toBeFocused();
   expect(calls).toHaveLength(1);
});

test('shows duplicate-scan warning with existing receipt links on 409 RETURN_ALREADY_RECEIVED', async ({
  page,
}) => {
  allow(page, 409);
  await serve(
    page,
    () => ({
      status: 409,
      json: {
        error: {
          code: 'RETURN_ALREADY_RECEIVED',
          message: SECRET,
          retryable: false,
          receipt_id: REC_ID,
        },
        meta: { correlation_id: 'corr-409' },
      },
    }),
    options
  );

  await page.getByLabel('Mã vận đơn hoàn').fill('GHN001234');
  await page.getByRole('button', { name: 'Xác nhận nhập hoàn' }).click();

  const warn = page.getByTestId('scan-feedback-warn');
  await expect(warn).toContainText('đã được quét nhận trước đó');
  await expect(warn).not.toContainText(SECRET);
  await expect(warn.getByRole('link', { name: 'Kiểm tra tình trạng' })).toHaveAttribute(
    'href',
    `/returns/scans/${REC_ID}/condition`
  );
});

test('401 on scan ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await page.getByLabel('Mã vận đơn hoàn').fill('GHN001234');
  await page.getByRole('button', { name: 'Xác nhận nhập hoàn' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});
