import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const RATE_VERSION_ID = '22222222-2222-4222-8222-222222222222';
const CID = '33333333-3333-4333-8333-333333333333';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ExpectedFeePanel } from './src/features/expected-fee/ExpectedFeePanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/shipments/${SHIPMENT_ID}/expected-fee');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(ExpectedFeePanel, { shipmentId: '${SHIPMENT_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = new RegExp(`/api/v1/shipments/${SHIPMENT_ID}/expected-fee`);

test('renders authoritative approved-version BASE_FREIGHT and VAT breakdown, then DATA_INCOMPLETE on recalculate, and passes axe', async ({
  page,
}) => {
  let calls = 0;

  await serve(
    page,
    () => {
      calls += 1;
      if (calls === 1) {
        return {
          status: 200,
          json: {
            data: {
              shipment_id: SHIPMENT_ID,
              carrier_code: 'GHN',
              tracking_code: 'GHN888999',
              status: 'CALCULATED',
              reasons: [],
              authoritative: true,
              rate_card: null,
              route_type: 'INTRA_PROVINCE',
              weight: {
                basis: 'CARRIER_CHARGED',
                chargeable_g: 1500,
                carrier_charged_g: 1500,
                declared_g: 1000,
                volumetric_g: 800,
              },
              components: [
                {
                  code: 'BASE_FREIGHT',
                  amount: 25000,
                  price_vnd: 25000,
                  rounded_g: 1500,
                  bracket: { up_to_g: 1000, fee_vnd: 20000 },
                  extra_steps: { step_g: 500, fee_vnd: 5000, count: 1 },
                },
                {
                  code: 'VAT',
                  amount: 2500,
                  vat_rate_bps: 1000,
                  prices_include_vat: false,
                  vat_rounding: 'HALF_UP',
                },
              ],
              uncovered_components: ['SURCHARGE', 'COD_FEE'],
              expected_total: 27500,
              rate_version_status: 'APPLIED',
              rate_version: {
                id: RATE_VERSION_ID,
                version: 3,
                service_code: 'STD',
                effective_from: '2026-01-01',
                effective_to: null,
                zone: 'INTRA_PROVINCE',
              },
            },
            meta: {
              correlation_id: CID,
              evaluated_at: '2026-12-06T02:30:00.000Z',
            },
          },
        };
      }
      return {
        status: 200,
        json: {
          data: {
            shipment_id: SHIPMENT_ID,
            carrier_code: 'GHN',
            tracking_code: 'GHN888999',
            status: 'DATA_INCOMPLETE',
            reasons: ['ZONE_UNRESOLVED'],
            authoritative: false,
            rate_card: null,
            route_type: 'INTER_PROVINCE',
            weight: {
              basis: 'SHOP_DECLARED',
              chargeable_g: 500,
              carrier_charged_g: null,
              declared_g: 500,
              volumetric_g: null,
            },
            components: [],
            uncovered_components: ['SURCHARGE'],
            expected_total: null,
            rate_version_status: 'APPLIED',
            rate_version: {
              id: RATE_VERSION_ID,
              version: 3,
              service_code: 'STD',
              effective_from: '2026-01-01',
              effective_to: null,
              zone: null,
            },
          },
          meta: {
            correlation_id: CID,
            evaluated_at: '2026-12-06T02:31:00.000Z',
          },
        },
      };
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('Có hiệu lực pháp lý đối soát (Biểu phí đã duyệt)')).toBeVisible();
  await expect(page.getByText(/27\.500\s*[₫đ]/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Cước cơ bản', exact: true })).toBeVisible();
  await expect(
    page.getByRole('cell', { name: 'Thuế giá trị gia tăng', exact: true })
  ).toBeVisible();
  await expect(page.getByRole('cell', { name: 'BASE_FREIGHT', exact: true })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'VAT', exact: true })).toHaveCount(0);

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);

  await page.getByRole('button', { name: 'Tính lại' }).click();
  await expect(
    page.getByText('Chưa có bảng ánh xạ vùng liên tỉnh cho phiên bản biểu phí đã duyệt.', {
      exact: true,
    })
  ).toBeVisible();
  await expect(
    page.getByText('Chỉ mang tính tham khảo: chưa đủ căn cứ kết luận sai phí')
  ).toBeVisible();
  await expect(page.locator('body')).not.toContainText('ZONE_UNRESOLVED');
});

test('shows 404 out-of-scope alert with recovery links and passes axe', async ({ page }) => {
  allow(page, 404);
  await serve(page, () => failure(404, 'RESOURCE_NOT_FOUND'), { match: API_MATCH });

  await expect(page.getByTestId('state-not-found')).toBeVisible();
  await expect(
    page.getByText(/Không tìm thấy vận đơn hoặc vận đơn nằm ngoài phạm vi chi nhánh\/kho/)
  ).toBeVisible();
  await expect(page.getByRole('link', { name: 'Lịch sử phiên kiểm toán' })).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
});

test('fails closed on synthetic authoritative payload and recovers on retry to foundation rate card', async ({
  page,
}) => {
  let calls = 0;
  await serve(
    page,
    () => {
      calls += 1;
      if (calls === 1) {
        return {
          status: 200,
          json: {
            data: {
              shipment_id: SHIPMENT_ID,
              carrier_code: 'GHN',
              tracking_code: 'GHN888999',
              status: 'CALCULATED',
              reasons: [],
              authoritative: true,
              rate_card: null,
              route_type: 'INTRA_PROVINCE',
              weight: {
                basis: 'CARRIER_CHARGED',
                chargeable_g: 1500,
                carrier_charged_g: 1500,
                declared_g: 1000,
                volumetric_g: 800,
              },
              components: [],
              uncovered_components: ['SURCHARGE'],
              expected_total: 27500,
              rate_version_status: 'UNCOVERED',
              rate_version: null,
            },
            meta: {
              correlation_id: CID,
              evaluated_at: '2026-12-06T02:32:00.000Z',
            },
          },
        };
      }
      return {
        status: 200,
        json: {
          data: {
            shipment_id: SHIPMENT_ID,
            carrier_code: 'GHN',
            tracking_code: 'GHN888999',
            status: 'CALCULATED',
            reasons: [],
            authoritative: false,
            rate_card: {
              id: '44444444-4444-4444-8444-444444444444',
              version: 2,
              effective_from: '2026-01-01',
              effective_to: null,
              volumetric_divisor: 5000,
            },
            route_type: 'INTER_PROVINCE',
            weight: {
              basis: 'VOLUMETRIC',
              chargeable_g: 2000,
              carrier_charged_g: null,
              declared_g: 1200,
              volumetric_g: 2000,
            },
            components: [
              {
                code: 'BASE_FREIGHT',
                amount: 32000,
                tier: {
                  weight_from_g: 1000,
                  weight_to_g: 2000,
                  base_fee: 27000,
                  step_fee: 5000,
                  step_weight_g: 1000,
                  steps: 1,
                },
              },
            ],
            uncovered_components: ['SURCHARGE', 'COD_FEE', 'VAT'],
            expected_total: 32000,
            rate_version_status: 'UNCOVERED',
            rate_version: null,
          },
          meta: {
            correlation_id: CID,
            evaluated_at: '2026-12-06T02:33:00.000Z',
          },
        },
      };
    },
    { match: API_MATCH }
  );

  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.getByText('Không thể tính cước dự kiến')).toBeVisible();
  await expect(page.getByText(/27\.500/)).toHaveCount(0);

  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('Bảng giá nền v2')).toBeVisible();
  await expect(page.getByRole('cell', { name: /^32\.000\s*[₫đ]$/ })).toBeVisible();
  await expect(
    page.getByText('Chỉ mang tính tham khảo: chưa đủ căn cứ kết luận sai phí')
  ).toBeVisible();
  await expect(page.locator('body')).not.toContainText('ZONE_UNRESOLVED');
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(
    page.getByText('Cần quyền kiểm toán đối soát và quyền xem biểu phí hợp đồng.', { exact: true })
  ).toBeVisible();
  await expect(page.locator('body')).not.toContainText('reconciliation:view_contract_rates');
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
