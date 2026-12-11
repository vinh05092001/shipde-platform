import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/shipping-options/quotes/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/shipping-options/quotes');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
    )
  );
};`;

registerLedgerHarness(APP);

const ACCT_1 = '11111111-1111-4111-8111-111111111111';
const ACCT_2 = '22222222-2222-4222-8222-222222222222';
const ACCT_3 = '33333333-3333-4333-8333-333333333333';
const ACCT_4 = '44444444-4444-4444-8444-444444444444';
const API_MATCH = /\/api\/v1\/shipping-options\/live-quotes$/;
// /shipping-options/quotes is gated on shipment:quote_carrier (FEAT-RBAC-01 page gates).
const QUOTE_PERMISSIONS = ['shipment:quote_carrier'];

function futureIso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

test('keeps AVAILABLE carrier usable alongside UNKNOWN_ERROR TIMEOUT, retries timed-out account alone, and passes axe', async ({
  page,
}) => {
  let callCount = 0;

  await serve(
    page,
    (_url, route) => {
      callCount += 1;
      const body = route.request().postDataJSON() as { account_ids?: string[] };
      if (callCount === 1) {
        return {
          status: 200,
          json: {
            data: {
              results: [
                {
                  carrier_account_id: ACCT_1,
                  carrier_code: 'GHN',
                  availability: 'AVAILABLE',
                  reason_code: null,
                  latency_ms: 145,
                  options: [
                    {
                      service_code: 'STANDARD',
                      total_fee_vnd: 28000,
                      expires_at: '2026-12-06T03:00:00.000Z',
                      sla_days: { min_days: 2, max_days: 3 },
                    },
                  ],
                },
                {
                  carrier_account_id: ACCT_2,
                  carrier_code: 'GHTK',
                  availability: 'UNKNOWN_ERROR',
                  reason_code: 'TIMEOUT',
                  latency_ms: 6000,
                  options: [],
                },
                {
                  carrier_account_id: ACCT_3,
                  carrier_code: 'JT',
                  availability: 'UNSUPPORTED',
                  reason_code: 'NEW_PROVIDER_REASON',
                  latency_ms: 0,
                  options: [],
                },
              ],
              truncated: false,
            },
            meta: { correlation_id: 'corr-lq-1' },
          },
        };
      }
      expect(body.account_ids).toEqual([ACCT_2]);
      return {
        status: 200,
        json: {
          data: {
            results: [
              {
                carrier_account_id: ACCT_2,
                carrier_code: 'GHTK',
                availability: 'AVAILABLE',
                reason_code: null,
                latency_ms: 220,
                options: [
                  {
                    service_code: 'FAST',
                    total_fee_vnd: 31000,
                    expires_at: null,
                    sla_days: { min_days: 1, max_days: 2 },
                  },
                ],
              },
            ],
            truncated: false,
          },
          meta: { correlation_id: 'corr-lq-2' },
        },
      };
    },
    { match: API_MATCH, permissions: QUOTE_PERMISSIONS }
  );

  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();
  await expect(page.getByText('Có giá đặt đơn')).toBeVisible();
  await expect(page.getByText(/28\.000\s*[₫đ]/).first()).toBeVisible();
  await expect(page.getByText('Báo giá cơ bản')).toBeVisible();
  await expect(page.getByText('Chưa xác định (lỗi/quá thời gian)')).toBeVisible();
  const available = page.getByTestId(`quote-account-${ACCT_1}`);
  await expect(available.getByText('Tài khoản GHN', { exact: false })).toBeVisible();
  await expect(available.getByText('145 ms')).toBeVisible();
  await expect(available).not.toContainText(ACCT_1);
  const timedOut = page.getByTestId(`quote-account-${ACCT_2}`);
  await expect(timedOut.getByText(/Hãng quá thời gian phản hồi/)).toBeVisible();
  await expect(timedOut).not.toContainText(ACCT_2);
  await expect(timedOut).not.toContainText('TIMEOUT');
  const unknown = page.getByTestId(`quote-account-${ACCT_3}`);
  await expect(unknown.getByText(/Lý do khác/)).toBeVisible();
  await expect(unknown).not.toContainText('NEW_PROVIDER_REASON');
  await expect(unknown).not.toContainText('Độ trễ:');

  await page.getByRole('button', { name: 'Thử hỏi lại tài khoản này' }).click();
  await expect(page.getByText(/31\.000\s*[₫đ]/).first()).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('AC-QTE-02-16: renders normalized fee components, truthful SEPARATE/INCLUDED/EXCLUDED/UNKNOWN VAT, SLA/EDD, pickup window, keyboard toggle, expired refresh and unavailable states', async ({
  page,
}) => {
  const receivedMs = Date.now() - 60_000;
  const receivedAt = new Date(receivedMs).toISOString();
  const providerExpiry = new Date(receivedMs + 30 * 60_000).toISOString();
  const policyExpiry15m = new Date(receivedMs + 15 * 60_000).toISOString();
  const policyExpiry24h = new Date(receivedMs + 24 * 60 * 60_000).toISOString();
  const expiredAt = new Date(receivedMs - 5 * 60_000).toISOString();
  const refreshedExpiry = futureIso(20 * 60_000);
  const refreshedReceived = new Date(Date.now() - 5_000).toISOString();

  let callCount = 0;

  await serve(
    page,
    (_url, route) => {
      callCount += 1;
      const body = route.request().postDataJSON() as { account_ids?: string[] };
      if (callCount === 1) {
        return {
          status: 200,
          json: {
            data: {
              results: [
                {
                  carrier_account_id: ACCT_1,
                  carrier_code: 'GHN',
                  availability: 'AVAILABLE',
                  reason_code: null,
                  latency_ms: 142,
                  options: [
                    {
                      service_code: 'STANDARD',
                      total_fee_vnd: 35500,
                      expires_at: providerExpiry,
                      sla_days: { min_days: 2, max_days: 3 },
                      normalized: {
                        service_code: 'STANDARD',
                        fee_catalog_revision: 'CATALOG-2026-10-31',
                        components: [
                          {
                            code: 'BASE_FREIGHT',
                            category: 'BASE',
                            amount_vnd: 25000,
                            vat_applicable: true,
                          },
                          {
                            code: 'REMOTE_AREA_SURCHARGE',
                            category: 'SURCHARGE',
                            amount_vnd: 3000,
                            vat_applicable: true,
                          },
                          {
                            code: 'COD_FEE',
                            category: 'COD',
                            amount_vnd: 3000,
                            vat_applicable: true,
                          },
                          {
                            code: 'INSURANCE_FEE',
                            category: 'INSURANCE',
                            amount_vnd: 2000,
                            vat_applicable: true,
                          },
                          {
                            code: 'VAT',
                            category: 'VAT',
                            amount_vnd: 2500,
                            vat_applicable: false,
                          },
                        ],
                        subtotal_excl_vat_vnd: 33000,
                        vat: { state: 'SEPARATE', amount_vnd: 2500 },
                        total_payable_vnd: 35500,
                        sla: {
                          estimated_delivery_at: '2026-12-08T10:00:00.000Z',
                          min_days: 2,
                          max_days: 3,
                        },
                        pickup_window: {
                          start_at: '2026-12-06T07:00:00.000Z',
                          end_at: '2026-12-06T10:00:00.000Z',
                        },
                        received_at: receivedAt,
                        expires_at: providerExpiry,
                        expiry_source: 'PROVIDER',
                        state: 'AVAILABLE',
                      },
                    },
                    {
                      service_code: 'EXPRESS',
                      total_fee_vnd: 42000,
                      expires_at: policyExpiry24h,
                      sla_days: { min_days: 1, max_days: 1 },
                      normalized: {
                        service_code: 'EXPRESS',
                        fee_catalog_revision: 'CATALOG-2026-10-31',
                        components: [
                          {
                            code: 'BASE_FREIGHT',
                            category: 'BASE',
                            amount_vnd: 40000,
                            vat_applicable: true,
                          },
                          {
                            code: 'SURCHARGE',
                            category: 'SURCHARGE',
                            amount_vnd: 2000,
                            vat_applicable: true,
                          },
                        ],
                        subtotal_excl_vat_vnd: null,
                        vat: { state: 'INCLUDED', amount_vnd: null },
                        total_payable_vnd: 42000,
                        sla: { estimated_delivery_at: null, min_days: 1, max_days: 1 },
                        pickup_window: null,
                        received_at: receivedAt,
                        expires_at: policyExpiry24h,
                        expiry_source: 'PLATFORM_POLICY',
                        state: 'AVAILABLE',
                      },
                    },
                  ],
                },
                {
                  carrier_account_id: ACCT_2,
                  carrier_code: 'VIETTEL_POST',
                  availability: 'AVAILABLE',
                  reason_code: null,
                  latency_ms: 215,
                  options: [
                    {
                      service_code: 'VTP_ECO',
                      total_fee_vnd: 21000,
                      expires_at: expiredAt,
                      sla_days: { min_days: 3, max_days: 5 },
                      normalized: {
                        service_code: 'VTP_ECO',
                        fee_catalog_revision: 'CATALOG-2026-10-31',
                        components: [
                          {
                            code: 'BASE_FREIGHT',
                            category: 'BASE',
                            amount_vnd: 21000,
                            vat_applicable: true,
                          },
                        ],
                        subtotal_excl_vat_vnd: 21000,
                        vat: { state: 'EXCLUDED', amount_vnd: null },
                        total_payable_vnd: 21000,
                        sla: { estimated_delivery_at: null, min_days: 3, max_days: 5 },
                        pickup_window: null,
                        received_at: receivedAt,
                        expires_at: expiredAt,
                        expiry_source: 'PROVIDER',
                        state: 'EXPIRED',
                      },
                    },
                    {
                      service_code: 'VTP_SAVER',
                      total_fee_vnd: 19500,
                      expires_at: policyExpiry15m,
                      sla_days: null,
                      normalized: {
                        service_code: 'VTP_SAVER',
                        fee_catalog_revision: 'CATALOG-2026-10-31',
                        components: [
                          {
                            code: 'BASE_FREIGHT',
                            category: 'BASE',
                            amount_vnd: 18000,
                            vat_applicable: true,
                          },
                          {
                            code: 'OTHER_FEE',
                            category: 'SURCHARGE',
                            amount_vnd: 1500,
                            vat_applicable: true,
                          },
                        ],
                        subtotal_excl_vat_vnd: null,
                        vat: { state: 'UNKNOWN', amount_vnd: null },
                        total_payable_vnd: 19500,
                        sla: { estimated_delivery_at: null, min_days: null, max_days: null },
                        pickup_window: null,
                        received_at: receivedAt,
                        expires_at: policyExpiry15m,
                        expiry_source: 'PLATFORM_POLICY',
                        state: 'AVAILABLE',
                      },
                    },
                  ],
                },
                {
                  carrier_account_id: ACCT_3,
                  carrier_code: 'GHTK',
                  availability: 'UNKNOWN_ERROR',
                  reason_code: 'ADDRESS_MAPPING_UNAVAILABLE',
                  latency_ms: 0,
                  options: [],
                },
                {
                  carrier_account_id: ACCT_4,
                  carrier_code: 'JT',
                  availability: 'UNSUPPORTED',
                  reason_code: 'DESTINATION_WARD_NOT_MAPPED',
                  latency_ms: 9,
                  options: [],
                },
              ],
              truncated: false,
            },
            meta: { correlation_id: 'corr-qte02-full' },
          },
        };
      }

      // Refresh expired VTP account alone
      expect(body.account_ids).toEqual([ACCT_2]);
      return {
        status: 200,
        json: {
          data: {
            results: [
              {
                carrier_account_id: callCount === 2 ? ACCT_1 : ACCT_2,
                carrier_code: 'VIETTEL_POST',
                availability: 'AVAILABLE',
                reason_code: null,
                latency_ms: 175,
                options: [
                  {
                    service_code: 'VTP_ECO',
                    total_fee_vnd: 21500,
                    expires_at: refreshedExpiry,
                    sla_days: { min_days: 3, max_days: 5 },
                    normalized: {
                      service_code: 'VTP_ECO',
                      fee_catalog_revision: 'CATALOG-2026-10-31',
                      components: [
                        {
                          code: 'BASE_FREIGHT',
                          category: 'BASE',
                          amount_vnd: 21500,
                          vat_applicable: true,
                        },
                      ],
                      subtotal_excl_vat_vnd: 21500,
                      vat: { state: 'EXCLUDED', amount_vnd: null },
                      total_payable_vnd: 21500,
                      sla: { estimated_delivery_at: null, min_days: 3, max_days: 5 },
                      pickup_window: null,
                      received_at: refreshedReceived,
                      expires_at: refreshedExpiry,
                      expiry_source: 'PROVIDER',
                      state: 'AVAILABLE',
                    },
                  },
                ],
              },
            ],
            truncated: false,
          },
          meta: { correlation_id: 'corr-qte02-refresh' },
        },
      };
    },
    { match: API_MATCH, permissions: QUOTE_PERMISSIONS }
  );

  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();

  // First normalized option (GHN STANDARD, SEPARATE VAT) is expanded by default
  const stdBreakdown = page.getByTestId('quote-breakdown-STANDARD');
  await expect(stdBreakdown).toBeVisible();
  await expect(stdBreakdown).toContainText('Cước chính');
  await expect(stdBreakdown).toContainText('Giao trong 2–3 ngày');
  await expect(stdBreakdown).toContainText('25.000 đ');
  await expect(stdBreakdown).toContainText('Phụ phí vùng xa');
  await expect(stdBreakdown).toContainText('Phí thu hộ');
  await expect(stdBreakdown).toContainText('Phí bảo hiểm');
  await expect(stdBreakdown).toContainText('Thuế GTGT');
  await expect(stdBreakdown).toContainText('Tạm tính chưa VAT');
  await expect(stdBreakdown).toContainText('33.000 đ');
  await expect(stdBreakdown).toContainText('35.500 đ');
  await expect(stdBreakdown).toContainText('Theo hãng vận chuyển');
  await expect(stdBreakdown).toContainText('CATALOG-2026-10-31');

  // Keyboard toggle for EXPRESS (INCLUDED VAT): Space expands, Enter collapses
  const expressRow = page.getByTestId('quote-option-EXPRESS');
  await expect(expressRow).toContainText('Đã gồm VAT');
  await expect(expressRow).toContainText('Giao trong 1 ngày');
  const expressToggle = expressRow.getByRole('button', {
    name: /^(Xem chi tiết phí|Thu gọn chi tiết)$/,
  });
  await expressToggle.focus();
  await expect(expressToggle).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Space');
  await expect(expressToggle).toHaveAttribute('aria-expanded', 'true');
  const expressBreakdown = page.getByTestId('quote-breakdown-EXPRESS');
  await expect(expressBreakdown).toBeVisible();
  await expect(expressBreakdown).toContainText('Đã gồm VAT (không tách lẻ)');
  await expect(expressBreakdown).toContainText('Theo chính sách nền tảng');
  await expect(expressBreakdown).not.toContainText('Tạm tính chưa VAT');

  // Expand VTP_SAVER (UNKNOWN VAT) via Enter
  const saverRow = page.getByTestId('quote-option-VTP_SAVER');
  await expect(saverRow).toContainText('Chưa nêu VAT');
  await expect(saverRow).toContainText('Hãng chưa báo thời gian giao');
  const saverToggle = saverRow.getByRole('button', { name: 'Xem chi tiết phí' });
  await saverToggle.focus();
  await page.keyboard.press('Enter');
  const saverBreakdown = page.getByTestId('quote-breakdown-VTP_SAVER');
  await expect(saverBreakdown).toBeVisible();
  await expect(saverBreakdown).toContainText('Chưa nêu VAT (không tự giả định)');
  await expect(saverBreakdown).not.toContainText('Tạm tính chưa VAT');

  // Expired VTP_ECO (EXCLUDED VAT) shows the refresh-before-creating-shipment notice and refreshes only ACCT_2
  const expiredNotice = page.getByTestId('quote-expired-notice-VTP_ECO');
  await expect(expiredNotice).toBeVisible();
  await expect(expiredNotice).toContainText('trước khi tạo vận đơn.');
  await expect(expiredNotice).not.toContainText('BR-QTE-03');
  await expect(page.getByTestId('quote-breakdown-VTP_ECO')).toContainText('Chưa gồm VAT');

  // Unavailable & Unsupported states stay distinct
  const unmappedCarrier = page.getByTestId(`quote-account-${ACCT_3}`);
  await expect(
    unmappedCarrier.getByText(/Chưa có bảng ánh xạ địa chỉ đang hiệu lực/)
  ).toBeVisible();
  await expect(unmappedCarrier).not.toContainText('ADDRESS_MAPPING_UNAVAILABLE');
  await expect(unmappedCarrier).not.toContainText('Độ trễ:');
  const unsupported = page.getByTestId(`quote-account-${ACCT_4}`);
  await expect(unsupported.getByText(/Địa chỉ gửi hoặc nhận chưa có mã tương ứng/)).toBeVisible();
  await expect(unsupported).not.toContainText('DESTINATION_WARD_NOT_MAPPED');

  // Refresh expired VTP account
  await expiredNotice.getByRole('button', { name: 'Làm mới báo giá tài khoản này' }).click();
  await expect(page.getByText('corr-qte02-refresh', { exact: false })).toBeVisible();
  await expect(expiredNotice).toBeVisible();
  await expect(page.getByTestId('quote-option-VTP_ECO')).toContainText('21.000 đ');
  await expiredNotice.getByRole('button', { name: 'Làm mới báo giá tài khoản này' }).click();
  await expect(expiredNotice).toHaveCount(0);
  await expect(page.getByTestId('quote-option-VTP_ECO')).toContainText('21.500 đ');
  await expect(page.getByTestId('quote-option-VTP_ECO')).toContainText('Còn hiệu lực');

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('AC-QTE-02-17: fails closed on contradictory normalized payload without rendering fabricated fees', async ({
  page,
}) => {
  const receivedAt = new Date(Date.now() - 60_000).toISOString();
  const expiresAt = futureIso(15 * 60_000);

  await serve(
    page,
    () => ({
      status: 200,
      json: {
        data: {
          results: [
            {
              carrier_account_id: ACCT_1,
              carrier_code: 'GHN',
              availability: 'AVAILABLE',
              reason_code: null,
              latency_ms: 95,
              options: [
                {
                  service_code: 'STANDARD',
                  total_fee_vnd: 25000,
                  expires_at: expiresAt,
                  sla_days: null,
                  normalized: {
                    service_code: 'STANDARD',
                    fee_catalog_revision: 'CATALOG-2026-10-31',
                    components: [
                      {
                        code: 'BASE_FREIGHT',
                        category: 'BASE',
                        amount_vnd: 25000,
                        vat_applicable: true,
                      },
                    ],
                    subtotal_excl_vat_vnd: null,
                    vat: { state: 'UNKNOWN', amount_vnd: 2500 },
                    total_payable_vnd: 25000,
                    sla: { estimated_delivery_at: null, min_days: null, max_days: null },
                    pickup_window: null,
                    received_at: receivedAt,
                    expires_at: expiresAt,
                    expiry_source: 'PROVIDER',
                    state: 'AVAILABLE',
                  },
                },
              ],
            },
          ],
          truncated: false,
        },
        meta: { correlation_id: 'corr-bad-qte02' },
      },
    }),
    { match: API_MATCH, permissions: QUOTE_PERMISSIONS }
  );

  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.getByText(/không đúng hợp đồng/)).toBeVisible();
  await expect(page.getByText('corr-bad-qte02')).toBeVisible();
  await expect(page.getByTestId('quote-option-STANDARD')).toHaveCount(0);
});

test('a rejected quote request marks and focuses the bad GSO codes and sends nothing', async ({
  page,
}) => {
  const seen = await serve(page, () => failure(500, 'INTERNAL_ERROR'), {
    match: API_MATCH,
    permissions: QUOTE_PERMISSIONS,
  });
  await page.locator('#lq-orig-dist').fill('');
  await page.locator('#lq-dest-ward').fill('');
  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();

  const district = page.locator('#lq-orig-dist');
  const ward = page.locator('#lq-dest-ward');
  await expect(district).toHaveAttribute('aria-invalid', 'true');
  await expect(district).toHaveAttribute('aria-describedby', 'lq-form-error');
  await expect(ward).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#lq-orig-prov')).not.toHaveAttribute('aria-invalid', 'true');
  await expect(district).toBeFocused();
  await expect(page.locator('#lq-form-error')).toHaveAttribute('role', 'alert');
  expect(seen).toHaveLength(0);

  await district.fill('760');
  await expect(district).not.toHaveAttribute('aria-invalid', 'true');
  await expect(ward).toHaveAttribute('aria-invalid', 'true');
});

test('shows safe 503 QUOTE_BUDGET_EXHAUSTED banner without echoing server text', async ({
  page,
}) => {
  allow(page, 503);
  await serve(page, () => failure(503, 'QUOTE_BUDGET_EXHAUSTED'), {
    match: API_MATCH,
    permissions: QUOTE_PERMISSIONS,
  });

  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();
  await expect(page.getByText(/Hết ngân sách thời gian 8 giây/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('403 shows ForbiddenPanel without echoing server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), {
    match: API_MATCH,
    permissions: QUOTE_PERMISSIONS,
  });

  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByText('corr-403')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), {
    match: API_MATCH,
    permissions: QUOTE_PERMISSIONS,
  });

  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
