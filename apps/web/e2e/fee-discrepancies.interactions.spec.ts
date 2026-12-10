import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const IMPORT_ID = '22222222-2222-4222-8222-222222222222';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { FeeDiscrepancyPanel } from './src/features/fee-discrepancies/FeeDiscrepancyPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/shipments/${SHIPMENT_ID}/fee-discrepancies');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(FeeDiscrepancyPanel, { shipmentId: '${SHIPMENT_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = new RegExp(`/api/v1/shipments/${SHIPMENT_ID}/fee-discrepancies$`);

const REPORT_RESPONSE = {
  data: {
    shipment_id: SHIPMENT_ID,
    carrier_code: 'GHN',
    tracking_code: 'GHN777888',
    shipment_status: 'DELIVERED',
    authoritative: false,
    vat_rule: {
      status: 'APPLIED',
      vat_rate_bps: 800,
      prices_include_vat: false,
      vat_rounding: 'HALF_UP',
    },
    lines: [
      {
        import_id: IMPORT_ID,
        import_revision: 1,
        row_number: 4,
        batch_ref: 'BATCH-2026-12',
        reported_on: '2026-12-05',
        charged_weight_g: 1000,
        expected_fee: {
          status: 'CALCULATED',
          reasons: [],
          weight_basis: 'CARRIER_CHARGED',
          chargeable_g: 1000,
        },
        components: [
          {
            component: 'FREIGHT',
            charged_vnd: 35000,
            expected_vnd: 28000,
            difference_vnd: 7000,
            outcome: 'OVERCHARGED',
            reason: null,
          },
          {
            component: 'SURCHARGE',
            charged_vnd: 0,
            expected_vnd: null,
            difference_vnd: null,
            outcome: 'UNVERIFIABLE',
            reason: 'NO_RULE',
          },
          {
            component: 'COD_FEE',
            charged_vnd: 0,
            expected_vnd: null,
            difference_vnd: null,
            outcome: 'UNVERIFIABLE',
            reason: 'NO_RULE',
          },
          {
            component: 'INSURANCE',
            charged_vnd: 0,
            expected_vnd: null,
            difference_vnd: null,
            outcome: 'UNVERIFIABLE',
            reason: 'NO_RULE',
          },
          {
            component: 'RETURN',
            charged_vnd: 0,
            expected_vnd: 0,
            difference_vnd: 0,
            outcome: 'MATCHED',
            reason: null,
          },
          {
            component: 'VAT',
            charged_vnd: 2500,
            expected_vnd: 2800,
            difference_vnd: -300,
            outcome: 'UNDERCHARGED',
            reason: null,
          },
        ],
      },
    ],
    lines_truncated: false,
    counts: { MATCHED: 1, OVERCHARGED: 1, UNDERCHARGED: 1, UNVERIFIABLE: 3 },
    suspected_overcharge_vnd: 7000,
    suspected_undercharge_vnd: 300,
  },
  meta: { correlation_id: 'corr-fee-disc-1', evaluated_at: '2026-12-06T01:45:00.000Z' },
};

test('renders separate suspected overcharge/undercharge, APPLIED 8% VAT rule, 6 fee components, and passes axe', async ({
  page,
}) => {
  await serve(page, () => ({ status: 200, json: REPORT_RESPONSE }), { match: API_MATCH });

  await expect(page.getByText('Vận đơn GHN777888 (GHN)')).toBeVisible();
  const notice = page.getByText(/Kết quả chỉ cho thấy chênh lệch nghi ngờ/);
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(
    'Khoản thu thừa và thu thiếu được tính riêng, không bù trừ lẫn nhau.'
  );
  await expect(page.locator('body')).not.toContainText(/BR-RATE-01|BR-AUD-01/);
  await expect(page.getByText(/7\.000\s*[₫đ]/).first()).toBeVisible();
  await expect(page.getByText(/300\s*[₫đ]/).first()).toBeVisible();
  await expect(page.getByText('Áp dụng 8%')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Cước chính' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Thuế GTGT (VAT)' })).toBeVisible();
  await expect(page.getByText('Chưa có quy tắc kiểm tra').first()).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(
    page.getByText('Tài khoản không có đủ quyền kiểm toán và xem bảng giá hợp đồng.')
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
