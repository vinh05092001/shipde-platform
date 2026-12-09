import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { SERVICEABILITY_PATH } from '../src/features/serviceability/serviceability-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const options = {
  list: SERVICEABILITY_PATH,
  at: '/shipping-options/serviceability',
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import ServiceabilityPage from './src/app/shipping-options/serviceability/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ServiceabilityPage /></AppShell></AuthProvider>);
  };
`);

test('renders AVAILABLE, UNKNOWN_ERROR (never shown as unsupported), UNSUPPORTED, INPUT_REQUIRED and passes a11y', async ({
  page,
}) => {
  const calls: Record<string, unknown>[] = [];

  await serve(
    page,
    (_url, route) => {
      calls.push(route.request().postDataJSON() as Record<string, unknown>);
      return {
        status: 200,
        json: {
          data: {
            rules_version: 'AVL-A1-RULES-1',
            catalog_revision: 'cat-2026-12',
            options: [
              {
                carrier_account_id: '11111111-1111-4111-8111-111111111111',
                carrier_code: 'GHN',
                environment: 'SANDBOX',
                service_code: 'STD',
                service_type: 'STANDARD',
                availability: 'AVAILABLE',
                reasons: [],
                input_hash: 'aaaa1111222233334444',
              },
              {
                carrier_account_id: '22222222-2222-4222-8222-222222222222',
                carrier_code: 'GHTK',
                environment: 'PRODUCTION',
                service_code: 'FAST',
                service_type: 'FAST',
                availability: 'UNKNOWN_ERROR',
                reasons: [{ code: 'CARRIER_TIMEOUT' }],
                input_hash: 'bbbb1111222233334444',
              },
              {
                carrier_account_id: '33333333-3333-4333-8333-333333333333',
                carrier_code: 'VIETTEL_POST',
                environment: 'PRODUCTION',
                service_code: 'VCN',
                service_type: 'FAST',
                availability: 'UNSUPPORTED',
                reasons: [{ code: 'COD_LIMIT_EXCEEDED' }],
                input_hash: 'cccc1111222233334444',
              },
              {
                carrier_account_id: '44444444-4444-4444-8444-444444444444',
                carrier_code: 'JT',
                environment: 'PRODUCTION',
                service_code: 'EZ',
                service_type: 'STANDARD',
                availability: 'INPUT_REQUIRED',
                reasons: [{ code: 'ADDRESS_LEVEL_REQUIRED', field: 'destination.ward_code' }],
                input_hash: 'dddd1111222233334444',
              },
            ],
          },
          meta: { correlation_id: 'corr-avl-ok' },
        },
      };
    },
    options
  );

  await expect(
    page.getByRole('heading', { name: 'Kiểm tra khả năng phục vụ hãng vận chuyển' })
  ).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Kiểm tra khả năng phục vụ' }).click();

  await expect(page.getByTestId('serviceability-results')).toBeVisible();
  await expect(page.getByRole('row', { name: /GHN — STD/ })).toContainText('Khả dụng');
  const unknownRow = page.getByRole('row', { name: /GHTK — FAST/ });
  await expect(unknownRow).toContainText('Chưa xác định');
  await expect(unknownRow).not.toContainText('Không hỗ trợ');
  await expect(page.getByRole('row', { name: /VIETTEL_POST — VCN/ })).toContainText(
    'Tiền thu hộ COD vượt hạn mức'
  );
  await expect(page.getByRole('row', { name: /JT — EZ/ })).toContainText('destination.ward_code');
  expect(calls[0]?.parcel).toEqual({ weight_g: 500 });
});

test('blocks partial dimensions client-side and handles 403 without leaking raw text', async ({
  page,
}) => {
  allow(page, 403);
  const seen = await serve(
    page,
    () => ({
      status: 403,
      json: {
        error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-avl-403' },
      },
    }),
    options
  );

  await page.getByLabel('Dài (cm, tùy chọn)').fill('20');
  await page.getByRole('button', { name: 'Kiểm tra khả năng phục vụ' }).click();
  await expect(page.getByLabel('Rộng (cm, tùy chọn)')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Cao (cm, tùy chọn)')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Rộng (cm, tùy chọn)')).toBeFocused();
  expect(seen).toHaveLength(0);
  await page.getByLabel('Dài (cm, tùy chọn)').fill('');
  await page.getByRole('button', { name: 'Kiểm tra khả năng phục vụ' }).click();

  const warn = page.getByTestId('serviceability-feedback-warn');
  await expect(warn).toContainText('corr-avl-403');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('401 on check ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);
  await page.getByRole('button', { name: 'Kiểm tra khả năng phục vụ' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

test('marks and focuses an empty origin province without sending a check', async ({ page }) => {
  const seen = await serve(page, () => ({ status: 500, json: {} }), options);

  const province = page.getByLabel('Mã tỉnh/TP *').first();
  await province.fill('');
  await page.getByRole('button', { name: 'Kiểm tra khả năng phục vụ' }).click();

  const error = page.getByText('Vui lòng nhập mã tỉnh/thành phố gửi hàng.');
  await expect(error).toHaveAttribute('role', 'alert');
  await expect(province).toHaveAttribute('aria-invalid', 'true');
  await expect(province).toHaveAttribute(
    'aria-describedby',
    (await error.getAttribute('id')) ?? ''
  );
  await expect(province).toBeFocused();
  expect(seen).toHaveLength(0);

  await province.fill('79');
  await expect(province).not.toHaveAttribute('aria-invalid', 'true');
});
