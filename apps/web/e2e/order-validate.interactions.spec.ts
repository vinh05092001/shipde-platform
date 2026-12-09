import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { ORDER_VALIDATE_PATH } from '../src/features/order-validation/order-validate-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const options = {
  list: ORDER_VALIDATE_PATH,
  at: '/orders/validate',
  // The page is gated on the create permission the API requires (event audit 08/12).
  permissions: ['order:view_create'],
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

  const success = page.getByRole('region', { name: /Đơn hàng hợp lệ/ });
  await expect(success).toBeVisible();
  await expect(page.getByTestId('order-validate-warnings')).toContainText('24 giờ qua');
  expect(calls[0]?.prohibited_goods_acknowledged).toBe(false);
  expect(calls[1]?.prohibited_goods_acknowledged).toBe(true);

  await page.getByLabel('Mã đơn hàng nguồn').fill('DH-002');
  await expect(success).toHaveCount(0);
  await expect(page.getByLabel(/Cam kết không gửi hàng cấm/)).toBeChecked();
  expect(calls).toHaveLength(2);
});

test('lists localized fields and issues without echoing unknown fields, codes or messages', async ({
  page,
}) => {
  const entered = 'DH-AC09-TEST';
  await serve(
    page,
    () => ({
      json: {
        data: {
          valid: false,
          blocking: [
            { field: 'source_order_code', code: 'DUPLICATE_ORDER_CODE', message: entered },
            { field: `body.${entered}`, code: entered, message: SECRET },
          ],
          warnings: [{ field: 'parcels[0]', code: 'DIMENSIONS_MISSING', message: entered }],
        },
      },
    }),
    options
  );
  await page.getByLabel('Mã đơn hàng nguồn').fill(entered);
  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();
  const result = page.getByRole('region', { name: /2 lỗi chặn/ });
  await expect(result.getByRole('listitem')).toHaveText([
    'Mã đơn hàng nguồn: Mã đơn hàng đã tồn tại trong cửa hàng',
    'Thông tin đơn hàng: Cần kiểm tra lại thông tin',
    'Kiện hàng: Chưa nhập kích thước kiện hàng (có thể ảnh hưởng cước quy đổi)',
  ]);
  await expect(result).not.toContainText(entered);
  await expect(result).not.toContainText(SECRET);
  await expect(page.getByLabel('Mã đơn hàng nguồn')).toHaveValue(entered);
});

test('keeps a role denial across edits and prevents implicit form submission', async ({ page }) => {
  allow(page, 403);
  const calls = await serve(page, () => failure(403, 'FORBIDDEN_PERMISSION_REQUIRED'), options);
  const submit = page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' });
  await page.getByLabel('Mã đơn hàng nguồn').fill('DH-DENIED');
  await submit.click();
  const denial = page.getByRole('alert').filter({ hasText: 'không có quyền kiểm tra' });
  await expect(denial).toBeVisible();
  const code = page.getByLabel('Mã đơn hàng nguồn');
  await code.fill('DH-EDIT');
  await expect(denial).toBeVisible();
  await expect(submit).toHaveCount(0);
  await code.press('Enter');
  const attempted = await page.getByRole('form').evaluate((form: HTMLFormElement) => {
    const original = window.fetch;
    let requests = 0;
    window.fetch = (...args) => {
      requests++;
      return original(...args);
    };
    try {
      form.requestSubmit();
      return requests;
    } finally {
      window.fetch = original;
    }
  });
  expect(attempted).toBe(0);
  await expect(denial).toBeVisible();
  expect(calls).toHaveLength(1);
});

test('shows SCOPE_FORBIDDEN warning on 403 without leaking raw server text', async ({ page }) => {
  allow(page, 403);
  const calls = await serve(
    page,
    (_url, route) =>
      route.request().postDataJSON().warehouse_id === 'W1'
        ? { json: { data: { valid: true, blocking: [], warnings: [] } } }
        : {
            status: 403,
            json: {
              error: { code: 'SCOPE_FORBIDDEN', message: SECRET, retryable: false },
              meta: { correlation_id: 'corr-src03-403' },
            },
          },
    options
  );

  await page.getByLabel('Mã đơn hàng nguồn').fill('DH-SCOPE');
  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();
  const warn = page.getByTestId('order-validate-feedback-warn');
  await expect(warn).toContainText('ngoài phạm vi ghi');
  await expect(warn).toContainText('corr-src03-403');
  await expect(page.locator('body')).not.toContainText(SECRET);
  await page.getByLabel('Mã kho gửi (ID/Code)').fill('W1');
  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();
  await expect(page.getByRole('region', { name: /Đơn hàng hợp lệ/ })).toBeVisible();
  expect(calls).toHaveLength(2);
});

test('401 ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);
  // Signing out revokes the session; answer it so the harness sees no failed request.
  await page.route('**/api/v1/sessions**', (route) => route.fulfill({ status: 204 }));
  await page.getByLabel('Mã đơn hàng nguồn').fill('DH-401');
  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

test('an empty order code is flagged on the field and never posted', async ({ page }) => {
  const calls = await serve(
    page,
    () => ({ json: { data: { valid: true, blocking: [], warnings: [] } } }),
    options
  );
  const code = page.getByLabel('Mã đơn hàng nguồn');
  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Nhập mã đơn hàng nguồn.' })
  ).toBeVisible();
  await expect(code).toHaveAttribute('aria-invalid', 'true');
  await expect(code).toBeFocused();
  await expect(code).toHaveAccessibleDescription('Nhập mã đơn hàng nguồn.');
  expect(calls).toHaveLength(0);
  await code.fill('DH-OK');
  await expect(code).not.toHaveAttribute('aria-invalid', 'true');
  await page.getByRole('button', { name: 'Kiểm tra hợp lệ đơn hàng' }).click();
  await expect(page.getByRole('region', { name: /Đơn hàng hợp lệ/ })).toBeVisible();
  expect(calls).toHaveLength(1);
});
