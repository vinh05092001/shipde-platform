import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { ORDER_VALIDATE_PATH } from '../src/features/order-validation/order-validate-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const options = {
  list: ORDER_VALIDATE_PATH,
  at: '/orders/validate',
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import OrderValidatePage from './src/app/orders/validate/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><OrderValidatePage /></AppShell></AuthProvider>);
  };
`);

test('surfaces blocking issues & warnings without clearing form inputs, then succeeds once acknowledged and passes a11y', async ({
  page,
}) => {
  const calls: Record<string, unknown>[] = [];

  await serve(
    page,
    (_url, route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      calls.push(body);
      if (body.prohibited_goods_acknowledged !== true) {
        return {
          status: 200,
          json: {
            data: {
              valid: false,
              blocking: [
                {
                  field: 'prohibited_goods_acknowledged',
                  code: 'PROHIBITED_GOODS_ACK_REQUIRED',
                  message: SECRET,
                },
                {
                  field: 'source_order_code',
                  code: 'DUPLICATE_ORDER_CODE',
                  message: SECRET,
                },
              ],
              warnings: [
                {
                  field: 'parcels[0]',
                  code: 'DIMENSIONS_MISSING',
                  message: SECRET,
                },
              ],
            },
            meta: { correlation_id: 'corr-src03-blocked' },
          },
        };
      }
      return {
        status: 200,
        json: {
          data: {
            valid: true,
            blocking: [],
            warnings: [
              {
                field: 'recipient.phone',
                code: 'POSSIBLE_DUPLICATE',
                message: 'Possible duplicate',
              },
            ],
          },
          meta: { correlation_id: 'corr-src03-ok' },
        },
      };
    },
    options
  );

  await expect(page.getByRole('heading', { name: 'Kiểm tra hợp lệ đơn hàng nguồn' })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel('Mã đơn hàng nguồn').fill('DH-001');
  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();

  await expect(page.getByTestId('order-validate-blocking')).toContainText(
    'Chưa xác nhận cam kết không gửi hàng cấm'
  );
  await expect(page.getByTestId('order-validate-warnings')).toContainText(
    'Chưa nhập kích thước kiện hàng'
  );
  // AC-SRC-03-09: never clear entered values & never render raw server message
  await expect(page.getByLabel('Mã đơn hàng nguồn')).toHaveValue('DH-001');
  await expect(page.locator('body')).not.toContainText(SECRET);

  await page.getByLabel(/Cam kết không gửi hàng cấm/).check();
  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();

  await expect(page.getByTestId('order-validate-result')).toContainText('Đơn hàng hợp lệ');
  await expect(page.getByTestId('order-validate-warnings')).toContainText('24 giờ qua');
  expect(calls[0]?.prohibited_goods_acknowledged).toBe(false);
  expect(calls[1]?.prohibited_goods_acknowledged).toBe(true);
});

test('shows SCOPE_FORBIDDEN warning on 403 without leaking raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(
    page,
    () => ({
      status: 403,
      json: {
        error: { code: 'SCOPE_FORBIDDEN', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-src03-403' },
      },
    }),
    options
  );

  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();
  const warn = page.getByTestId('order-validate-feedback-warn');
  await expect(warn).toContainText('ngoài phạm vi ghi');
  await expect(warn).toContainText('corr-src03-403');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('401 ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);
  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});
