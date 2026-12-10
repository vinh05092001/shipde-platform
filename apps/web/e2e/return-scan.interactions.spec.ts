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
  await page.getByRole('button', { name: 'Nhập mã vận đơn' }).click();
  await expect(page.getByLabel('Mã vận đơn hoàn')).toBeFocused();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel('Mã vận đơn hoàn').fill('ghn001234');
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(page.getByTestId('scan-feedback-success')).toContainText('GHN001234');
  await expect(page.getByRole('row', { name: /GHN001234/ })).toBeVisible();
  const carrier = page
    .getByRole('row', { name: /GHN001234/ })
    .getByRole('cell')
    .first();
  await expect(carrier.getByText('Giao Hàng Nhanh', { exact: true })).toBeVisible();
  await expect(carrier.getByText('GHN', { exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: /GHN001234/ })).toContainText('05/12/2026');
  await expect(page.getByText('scan-ok', { exact: true })).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText('scan-ok', { exact: true })).toBeVisible();
  const actions = page.getByRole('button', { name: 'Thao tác với vận đơn GHN001234' });
  await actions.click();
  const dialog = page.getByRole('dialog', { name: 'Thao tác với phiếu nhận' });
  await expect(dialog.getByRole('link', { name: 'Kiểm tra tình trạng' })).toHaveAttribute(
    'href',
    `/returns/scans/${REC_ID}/condition`
  );
  await expect(dialog.getByRole('link', { name: 'Chuỗi lưu giữ' })).toHaveAttribute(
    'href',
    `/returns/${REC_ID}/custody`
  );
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(calls.length).toBe(1);
  expect((calls[0].body as { waybill: string }).waybill).toBe('GHN001234');
  expect(calls[0].key?.length).toBeGreaterThanOrEqual(16);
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

test('a retry keeps the original scan command and records one receipt', async ({ page }) => {
  allow(page, 503);
  const scans: { body: unknown; key: string | undefined }[] = [];
  await serve(
    page,
    (_url, route) => {
      scans.push({
        body: route.request().postDataJSON(),
        key: route.request().headers()['idempotency-key'],
      });
      return scans.length === 1
        ? failure(503, 'SERVICE_UNAVAILABLE')
        : { status: 201, json: { data: makeReceipt(), meta: { correlation_id: 'retried-scan' } } };
    },
    options
  );
  await page.getByLabel('Mã vận đơn hoàn').fill('GHN001234');
  await page.getByRole('button', { name: 'Xác nhận nhập hoàn' }).click();
  const error = page.getByTestId('scan-feedback-error');
  await expect(error).toContainText('Chưa thể ghi nhận kiện hoàn');
  await expect(error).not.toContainText(SECRET);
  await error.getByRole('button', { name: 'Gửi lại lượt quét' }).click();
  await expect(page.getByRole('row', { name: /GHN001234/ })).toHaveCount(1);
  const counters = page.getByLabel('Kết quả quét trong phiên');
  const received = counters.getByRole('button', { name: 'Phiếu đã nhận 1', exact: true });
  const failed = counters.getByRole('button', { name: 'Lượt quét lỗi 1', exact: true });
  await expect(received).toHaveAttribute('aria-pressed', 'true');
  await failed.click();
  await expect(failed).toHaveAttribute('aria-pressed', 'true');
  const failures = page.getByRole('region', { name: 'Lượt quét lỗi trong phiên (1)' });
  await expect(failures).toContainText('GHN001234');
  await expect(failures).toContainText('Chưa gửi được lượt quét');
  await expect(failures).not.toContainText(SECRET);
  await expect(page.getByRole('table', { name: 'Phiếu đã quét trong phiên' })).toHaveCount(0);
  await received.click();
  await expect(page.getByRole('row', { name: /GHN001234/ })).toHaveCount(1);
  expect(scans).toHaveLength(2);
  expect(scans[1]).toEqual(scans[0]);
});

test('a refused scan shows the local recovery action and keeps the reference collapsed', async ({
  page,
}) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  const input = page.getByLabel('Mã vận đơn hoàn');
  await input.fill('GHN001234');
  await input.press('Enter');
  const warning = page.getByTestId('scan-feedback-warn');
  await expect(warning).toContainText('Chưa có quyền nhận kiện này');
  await expect(warning).not.toContainText(SECRET);
  await expect(warning.getByText('corr-403')).toBeHidden();
  await warning.getByRole('button', { name: 'Kiểm tra mã vận đơn' }).click();
  await expect(input).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Phiếu đã quét trong phiên (0)' })).toBeVisible();
});

test('401 on scan ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await page.getByLabel('Mã vận đơn hoàn').fill('GHN001234');
  await page.getByRole('button', { name: 'Xác nhận nhập hoàn' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Xem hoàn chờ nhập' })).toHaveCount(0);
  await expect(page.getByText('corr-401')).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText('corr-401')).toBeVisible();
});
