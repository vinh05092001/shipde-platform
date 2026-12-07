import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const SHIPMENT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { CodFindingsPanel } from './src/features/cod-findings/CodFindingsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/imports/${IMPORT_ID}/cod-findings');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(CodFindingsPanel, { importId: '${IMPORT_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = new RegExp(`/api/v1/carrier-statements/imports/${IMPORT_ID}/cod-findings`);

test('runs initial body-free COD check after 409 COD_CHECK_NOT_RUN, filters outcome, and passes axe', async ({
  page,
}) => {
  allow(page, 409);
  let checked = false;

  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      if (method === 'GET') {
        if (!checked) return failure(409, 'COD_CHECK_NOT_RUN');
        const outcome = url.searchParams.get('outcome');
        const allItems = [
          {
            row_number: 1,
            waybill: 'GHN111',
            shipment_id: SHIPMENT_ID,
            shipment_status: 'DELIVERED',
            outcome: 'COD_SHORT',
            carrier_cod_vnd: 200000,
            expected_cod_vnd: 250000,
            difference_vnd: -50000,
            suspected_amount_vnd: 50000,
          },
          {
            row_number: 2,
            waybill: 'GHN999',
            shipment_id: null,
            shipment_status: null,
            outcome: 'NO_SHIPMENT',
            carrier_cod_vnd: 100000,
            expected_cod_vnd: null,
            difference_vnd: null,
            suspected_amount_vnd: null,
          },
        ];
        const items = outcome ? allItems.filter((item) => item.outcome === outcome) : allItems;
        return {
          status: 200,
          json: {
            data: {
              import_id: IMPORT_ID,
              carrier_account_id: ACCOUNT_ID,
              outcome,
              items,
              next_cursor: null,
            },
            meta: { correlation_id: 'corr-cod-list' },
          },
        };
      }
      if (method === 'POST') {
        expect(route.request().postData()).toBeNull();
        checked = true;
        return {
          status: 201,
          json: {
            data: {
              import_id: IMPORT_ID,
              carrier_account_id: ACCOUNT_ID,
              line_count: 2,
              counts: { MATCHED: 0, COD_SHORT: 1, COD_OVER: 0, NO_SHIPMENT: 1, UNVERIFIABLE: 0 },
              findings: [
                {
                  row_number: 1,
                  waybill: 'GHN111',
                  shipment_id: SHIPMENT_ID,
                  shipment_status: 'DELIVERED',
                  outcome: 'COD_SHORT',
                  carrier_cod_vnd: 200000,
                  expected_cod_vnd: 250000,
                  difference_vnd: -50000,
                  suspected_amount_vnd: 50000,
                },
              ],
              findings_truncated: false,
              checked_by: ACTOR_ID,
              checked_at: '2026-12-05T10:00:00.000Z',
            },
            meta: { correlation_id: 'corr-cod-post' },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('Bảng kê chưa được chạy kiểm tra COD')).toBeVisible();
  await page.getByRole('button', { name: 'Chạy kiểm tra COD lần đầu' }).click();

  await expect(page.getByText('Mới chạy (201)')).toBeVisible();
  await expect(page.getByText('GHN111')).toBeVisible();
  await expect(page.getByText('GHN999')).toBeVisible();
  await expect(page.getByText(/-50\.000\s*[₫đ]/).first()).toBeVisible();

  await page.getByLabel('Lọc theo kết quả').selectOption('COD_SHORT');
  await expect(page.getByText('GHN111')).toBeVisible();
  await expect(page.getByText('GHN999')).toHaveCount(0);

  const findingsTable = page.getByRole('region', { name: 'Bảng kết quả đối chiếu COD' });
  await expect(findingsTable.getByRole('table')).toBeVisible();
  await page.getByLabel('Lọc theo kết quả').focus();
  await page.keyboard.press('Tab');
  await expect(findingsTable).toBeFocused();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(
    page.getByText(/Tài khoản không có đủ quyền hoặc có vận đơn trong bảng kê nằm ngoài phạm vi/)
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
