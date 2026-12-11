import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { QUOTE_COMPARISON_PATH } from '../src/features/quote-comparison/quote-comparison-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const options = {
  list: QUOTE_COMPARISON_PATH,
  at: '/shipping-options/compare',
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import QuoteComparisonPage from './src/app/shipping-options/compare/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><QuoteComparisonPage /></AppShell></AuthProvider>);
  };
`);

test('renders cheapest/fastest/balanced badges, quiet history note, timed-out account isolation and passes a11y', async ({
  page,
}) => {
  await serve(
    page,
    () => ({
      status: 200,
      json: {
        data: {
          results: [
            {
              carrier_account_id: '11111111-1111-4111-8111-111111111111',
              carrier_code: 'GHN',
              availability: 'AVAILABLE',
              reason_code: null,
              latency_ms: 190,
              options: [
                {
                  service_code: 'ECO',
                  total_fee_vnd: 22000,
                  expires_at: '2026-12-06T12:00:00.000Z',
                  sla_days: { min_days: 3, max_days: 4 },
                },
              ],
            },
            {
              carrier_account_id: '22222222-2222-4222-8222-222222222222',
              carrier_code: 'GHTK',
              availability: 'UNKNOWN_ERROR',
              reason_code: 'TIMEOUT',
              latency_ms: 5000,
              options: [],
            },
            {
              carrier_account_id: '33333333-3333-4333-8333-333333333333',
              carrier_code: 'VIETTEL_POST',
              availability: 'AVAILABLE',
              reason_code: null,
              latency_ms: 310,
              options: [
                {
                  service_code: 'EXP',
                  total_fee_vnd: 35000,
                  expires_at: '2026-12-06T12:00:00.000Z',
                  sla_days: { min_days: 1, max_days: 2 },
                },
              ],
            },
          ],
          truncated: false,
          compared_at: '2026-12-06T01:00:00.000Z',
          options: [
            {
              carrier_account_id: '11111111-1111-4111-8111-111111111111',
              carrier_code: 'GHN',
              service_code: 'ECO',
              total_fee_vnd: 22000,
              sla_days: { min_days: 3, max_days: 4 },
              expires_at: '2026-12-06T12:00:00.000Z',
              balanced_score: 63,
              badges: ['CHEAPEST', 'BALANCED'],
              historical_performance: null,
            },
            {
              carrier_account_id: '33333333-3333-4333-8333-333333333333',
              carrier_code: 'VIETTEL_POST',
              service_code: 'EXP',
              total_fee_vnd: 35000,
              sla_days: { min_days: 1, max_days: 2 },
              expires_at: '2026-12-06T12:00:00.000Z',
              balanced_score: 50,
              badges: ['FASTEST'],
              historical_performance: null,
            },
          ],
          history: {
            available: false,
            reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE',
          },
        },
        meta: { correlation_id: 'corr-sel01-ok' },
      },
    }),
    options
  );

  await expect(
    page.getByRole('heading', { name: 'So sánh báo giá vận chuyển trực tiếp' })
  ).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'So sánh báo giá trực tiếp' }).click();

  await expect(page.getByTestId('quote-compare-history-note')).toContainText(
    'Chưa có dữ liệu hiệu suất lịch sử'
  );
  const ghnRow = page.getByRole('row', { name: /GHN — ECO/ });
  await expect(ghnRow).toContainText('Rẻ nhất');
  await expect(ghnRow).toContainText('Cân bằng');
  await expect(ghnRow).toContainText('22.000 đ');
  await expect(ghnRow).toContainText('63/100');

  const vtpRow = page.getByRole('row', { name: /Viettel Post — EXP/ });
  await expect(vtpRow).toContainText('Nhanh nhất');
  await expect(vtpRow).toContainText('Giao trong 1–2 ngày');

  const ghtkRow = page.getByRole('row', { name: /GHTK/ });
  await expect(ghtkRow).toContainText('Chưa xác định');
  await expect(ghtkRow).toContainText('TIMEOUT');
});

test('shows safe warning on 403 without leaking raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(
    page,
    () => ({
      status: 403,
      json: {
        error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-sel01-403' },
      },
    }),
    options
  );

  await page.getByRole('button', { name: 'So sánh báo giá trực tiếp' }).click();
  const warn = page.getByTestId('quote-compare-feedback-warn');
  await expect(warn).toContainText('corr-sel01-403');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('a rejected compare marks and focuses the first empty origin field and sends nothing', async ({
  page,
}) => {
  const seen = await serve(page, () => ({ status: 500, json: {} }), options);
  await page.locator('#qc-origin-district').fill('');
  await page.locator('#qc-origin-ward').fill('');
  await page.getByRole('button', { name: 'So sánh báo giá trực tiếp' }).click();

  const district = page.locator('#qc-origin-district');
  const ward = page.locator('#qc-origin-ward');
  await expect(district).toHaveAttribute('aria-invalid', 'true');
  await expect(district).toHaveAttribute('aria-describedby', 'qc-form-error');
  await expect(ward).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#qc-origin-province')).not.toHaveAttribute('aria-invalid', 'true');
  await expect(district).toBeFocused();
  await expect(page.locator('#qc-form-error')).toHaveAttribute('role', 'alert');
  expect(seen).toHaveLength(0);

  await district.fill('760');
  await ward.fill('26734');
  await expect(district).not.toHaveAttribute('aria-invalid', 'true');
  await expect(ward).not.toHaveAttribute('aria-describedby', 'qc-form-error');
});

test('401 ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);
  await page.getByRole('button', { name: 'So sánh báo giá trực tiếp' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

test('accepts normalized LiveQuoteOption in comparison results[] and rejects contradictory normalized data', async ({
  page,
}) => {
  let call = 0;
  await serve(
    page,
    () => {
      call += 1;
      if (call === 1) {
        return {
          status: 200,
          json: {
            data: {
              results: [
                {
                  carrier_account_id: '11111111-1111-4111-8111-111111111111',
                  carrier_code: 'GHN',
                  availability: 'AVAILABLE',
                  reason_code: null,
                  latency_ms: 175,
                  options: [
                    {
                      service_code: 'ECO',
                      total_fee_vnd: 22000,
                      expires_at: '2026-12-06T03:15:00.000Z',
                      sla_days: { min_days: 2, max_days: 3 },
                      normalized: {
                        service_code: 'ECO',
                        fee_catalog_revision: 'CATALOG-2026-10-31',
                        components: [
                          {
                            code: 'BASE_FREIGHT',
                            category: 'BASE',
                            amount_vnd: 20000,
                            vat_applicable: true,
                          },
                          {
                            code: 'VAT',
                            category: 'VAT',
                            amount_vnd: 2000,
                            vat_applicable: false,
                          },
                        ],
                        subtotal_excl_vat_vnd: 20000,
                        vat: { state: 'SEPARATE', amount_vnd: 2000 },
                        total_payable_vnd: 22000,
                        sla: { estimated_delivery_at: null, min_days: 2, max_days: 3 },
                        pickup_window: null,
                        received_at: '2026-12-06T03:00:00.000Z',
                        expires_at: '2026-12-06T03:15:00.000Z',
                        expiry_source: 'PLATFORM_POLICY',
                        state: 'AVAILABLE',
                      },
                    },
                  ],
                },
              ],
              truncated: false,
              compared_at: '2026-12-06T03:01:00.000Z',
              options: [
                {
                  carrier_account_id: '11111111-1111-4111-8111-111111111111',
                  carrier_code: 'GHN',
                  service_code: 'ECO',
                  total_fee_vnd: 22000,
                  sla_days: { min_days: 2, max_days: 3 },
                  expires_at: '2026-12-06T03:15:00.000Z',
                  balanced_score: 100,
                  badges: ['CHEAPEST', 'FASTEST', 'BALANCED'],
                  historical_performance: null,
                },
              ],
              history: {
                available: false,
                reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE',
              },
            },
            meta: { correlation_id: 'corr-sel01-norm-ok' },
          },
        };
      }
      return {
        status: 200,
        json: {
          data: {
            results: [
              {
                carrier_account_id: '11111111-1111-4111-8111-111111111111',
                carrier_code: 'GHN',
                availability: 'AVAILABLE',
                reason_code: null,
                latency_ms: 175,
                options: [
                  {
                    service_code: 'ECO',
                    total_fee_vnd: 22000,
                    expires_at: '2026-12-06T03:15:00.000Z',
                    sla_days: null,
                    normalized: {
                      service_code: 'ECO',
                      fee_catalog_revision: 'CATALOG-2026-10-31',
                      components: [
                        {
                          code: 'BASE_FREIGHT',
                          category: 'BASE',
                          amount_vnd: 22000,
                          vat_applicable: true,
                        },
                      ],
                      subtotal_excl_vat_vnd: null,
                      vat: { state: 'UNKNOWN', amount_vnd: 2000 },
                      total_payable_vnd: 22000,
                      sla: { estimated_delivery_at: null, min_days: null, max_days: null },
                      pickup_window: null,
                      received_at: '2026-12-06T03:00:00.000Z',
                      expires_at: '2026-12-06T03:15:00.000Z',
                      expiry_source: 'PLATFORM_POLICY',
                      state: 'AVAILABLE',
                    },
                  },
                ],
              },
            ],
            truncated: false,
            compared_at: '2026-12-06T03:01:00.000Z',
            options: [],
            history: {
              available: false,
              reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE',
            },
          },
          meta: { correlation_id: 'corr-sel01-norm-bad' },
        },
      };
    },
    options
  );

  await page.getByRole('button', { name: 'So sánh báo giá trực tiếp' }).click();
  await expect(page.getByRole('row', { name: /GHN — ECO/ })).toContainText('22.000 đ');

  await page.getByRole('button', { name: 'So sánh báo giá trực tiếp' }).click();
  await expect(page.getByTestId('quote-compare-feedback-error')).toContainText(
    'corr-sel01-norm-bad'
  );
});
