import { addLocationStyles } from './location-list-layout';
import { mockStations, checkStationList, warehouses } from './quote-station-fixtures';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, serve, SECRET } from './cod-ledger-harness';

registerLedgerHarness(`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import Page from './src/app/shipping-options/compare/page';
  import {AuthProvider} from './src/context/AuthContext';
  import {AppShell} from './src/components/shell/AppShell';
  window.mountLedger = at => {history.replaceState(null,'',at); createRoot(document.querySelector('#root')).render(<AuthProvider><AppShell defaultOpen><Page/></AppShell></AuthProvider>);};
`);
const a = '11111111-1111-4111-8111-111111111111',
  b = '22222222-2222-4222-8222-222222222222';
const route =
  '/shipping-options/compare?warehouse_id=wh&destProvince=01&destWard=00001&weightGram=800';
const options = {
  at: route,
  list: '/api/v1/shipping-options/comparison',
  permissions: ['shipment:quote_carrier'],
};
const at = '2026-12-11T01:00:00Z';
const quote = {
  service_code: 'ECO',
  total_fee_vnd: 22000,
  expires_at: null,
  sla_days: { min_days: 1, max_days: 2 },
};
const confirmed = { status: 'CONFIRMED', source: 'GHN báo giá', reason: null };
const option = {
  carrier_account_id: a,
  carrier_code: 'GHN',
  ...quote,
  balanced_score: 75,
  badges: ['CHEAPEST', 'FASTEST', 'BALANCED'],
  historical_performance: null,
  handoff: {
    delivery: confirmed,
    dropoff: confirmed,
    pickup: { ...confirmed, status: 'UNVERIFIED', reason: 'Hãng chỉ xác nhận cả tuyến' },
  },
  reliability: {
    metric: 'DELIVERY_SUCCESS_RATE',
    scope: 'SHOP_CARRIER',
    window_days: 30,
    delivered: 48,
    settled: 50,
    rate: 0.96,
    level: 'INDICATIVE',
  },
  fetched_at: at,
  vat_included: true,
  fees: [{ code: 'COD_FEE', amount_vnd: 0 }],
};
const available = {
  carrier_account_id: a,
  carrier_code: 'GHN',
  availability: 'AVAILABLE',
  reason_code: null,
  latency_ms: 200,
  options: [quote],
};
const failed = {
  carrier_account_id: b,
  carrier_code: 'JT',
  availability: 'UNKNOWN_ERROR',
  reason_code: 'TIMEOUT',
  latency_ms: 6000,
  options: [],
};
const base = {
  compared_at: at,
  truncated: false,
  history: { available: false, reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE' },
};
test.beforeEach(async ({ page }) => {
  await warehouses(page);
  await mockStations(page);
});
for (const width of [1440, 390])
  test(`filter, select, inspect, retry and invalidate at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const bodies: Record<string, unknown>[] = [];
    let answer!: () => void;
    const waitForAnswer = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await serve(
      page,
      async (_url, r) => {
        bodies.push(r.request().postDataJSON());
        await waitForAnswer;
        return {
          json: {
            data: {
              ...base,
              results: bodies.length === 1 ? [available, failed] : [failed],
              options: bodies.length === 1 ? [option] : [],
            },
          },
        };
      },
      options
    );
    await addLocationStyles(page);
    await page.getByRole('button', { name: 'So sánh', exact: true }).click();
    await expect(page.getByText('Đang hỏi giá các tài khoản hãng…')).toBeVisible();
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(2);
    answer();
    await expect(page.getByText('Rẻ nhất', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Hãng tới lấy', exact: true }).click();
    // Pickup is unverified by the carrier: the row stays visible and says so instead of vanishing.
    await expect(page.getByRole('button', { name: 'Chọn', exact: true })).toHaveCount(1);
    await expect(page.getByText(/Lấy tại kho · Chưa xác minh/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Tự mang ra bưu cục', exact: true }).click();
    await page.getByRole('button', { name: 'Chọn', exact: true }).click();
    await checkStationList(page);
    await expect(page.getByRole('link', { name: 'Dùng', exact: true })).toHaveAttribute(
      'href',
      new RegExp('/orders/new[?]carrier_account_id=' + a + '&service_code=ECO&handoff=dropoff')
    );
    await page.getByRole('button', { name: /Chi tiết/ }).click();
    await expect(page.getByText(/Phí thu hộ.*0 đ/)).toBeVisible();
    await expect(page.getByText('Đã gồm VAT')).toBeVisible();
    await expect(page.getByText(/96%.*50 đơn/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: test.info().outputPath('comparison-' + width + '.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: /Thử lại/ }).click();
    await expect(page.getByRole('link', { name: 'Chỉ đường' })).toHaveCount(2);
    await expect.poll(() => bodies.length).toBe(2);
    expect(bodies[1].account_ids).toEqual([b]);
    expect(bodies[0].destination).toEqual({
      province_code: '01',
      district_code: null,
      ward_code: '00001',
    });
    if (width === 390) await page.getByRole('button', { name: /Sửa tuyến/ }).click();
    await page.getByLabel('Khối lượng (g)').fill('900');
    await expect(page).toHaveURL(/weightGram=900/);
    await expect(page.getByRole('status').filter({ hasText: 'thông số cũ' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Dùng', exact: true })).toHaveCount(0);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

test('refusals are verbatim, empty and timeouts have distinct recovery states', async ({
  page,
}) => {
  const replies = [
    [
      {
        ...failed,
        availability: 'UNSUPPORTED',
        reason_code: 'ROUTE_NOT_SERVED',
        refusal_message: 'Cân nặng không hợp lệ',
      },
    ],
    [failed],
    [],
  ];
  await serve(
    page,
    () => ({ json: { data: { ...base, results: replies.shift(), options: [] } } }),
    options
  );
  for (const message of [
    'Cân nặng không hợp lệ',
    'Mọi hãng đều lỗi hoặc quá giờ',
    'Chưa có tài khoản báo giá',
  ]) {
    await page.getByRole('button', { name: 'So sánh', exact: true }).click();
    await expect(page.getByText(message, { exact: true })).toBeVisible();
  }
});
test('station outage retries the selected route, with separate empty and permission states', async ({
  page,
}) => {
  await mockStations(page, ['outage', 'empty', 'permission']);
  await serve(
    page,
    () => ({ json: { data: { ...base, results: [available], options: [option] } } }),
    options
  );
  await page.getByRole('button', { name: 'So sánh', exact: true }).click();
  const choose = page.getByRole('button', { name: 'Chọn', exact: true });
  await choose.click();
  await page.getByRole('button', { name: 'Thử lại tra cứu' }).click();
  await expect(page.getByText('GHN không có điểm gửi trong khu vực này')).toBeVisible();
  await page.getByRole('button', { name: 'Tự mang ra bưu cục', exact: true }).click();
  await choose.click();
  await expect(page.getByText('Tài khoản chưa có quyền tra cứu bưu cục')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Tra cứu trên trang GHN' })).toHaveAttribute(
    'href',
    'https://ghn.vn/pages/diem-giao-nhan'
  );
});
test('invalid weight keeps input, focuses the field and sends nothing', async ({ page }) => {
  const seen = await serve(page, () => ({ json: {} }), options);
  const field = page.getByLabel('Khối lượng (g)');
  await field.fill('0');
  await page.getByRole('button', { name: 'So sánh', exact: true }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(seen).toHaveLength(0);
});
for (const status of [401, 403, 503])
  test(`HTTP ${status} preserves safe recovery`, async ({ page }) => {
    allow(page, status);
    await serve(
      page,
      () => failure(status, status === 503 ? 'QUOTE_BUDGET_EXHAUSTED' : 'FORBIDDEN'),
      options
    );
    await page.getByRole('button', { name: 'So sánh', exact: true }).click();
    await expect(page.getByText('corr-' + status, { exact: false }).first()).toBeVisible();
    await expect(page.locator('body')).not.toContainText(SECRET);
    if (status === 401) await expect(page.getByTestId('signed-out')).toBeVisible();
    if (status === 403)
      await expect(page.getByRole('button', { name: 'So sánh', exact: true })).toHaveCount(0);
  });

test('confirm a destination, edit dimensions and use the selected draft link; Back restores the route', async ({
  page,
}) => {
  await page.route('**/api/v1/addresses/normalize/preview', (r) =>
    r.fulfill({
      json: {
        data: {
          status: 'MATCHED',
          reference_version: 'v1',
          requires_confirmation: false,
          candidates: [
            {
              province: { code: '01', name: 'Hà Nội' },
              district: null,
              ward: { code: '00001', name: 'Ba Đình' },
            },
          ],
        },
      },
    })
  );
  await page.route('**/shipment-drafts/33333333-3333-4333-8333-333333333333?**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<title>Bản nháp</title>' })
  );
  await serve(
    page,
    (_url, r) => {
      expect(r.request().postDataJSON().parcel).toEqual({
        weight_gram: 500,
        declared_value_vnd: 15000,
        length_cm: 10,
        width_cm: 20,
        height_cm: 30,
      });
      return { json: { data: { ...base, results: [available], options: [option] } } };
    },
    { ...options, at: '/shipping-options/compare?draft_id=33333333-3333-4333-8333-333333333333' }
  );
  await page.getByLabel('Kho gửi').selectOption('wh');
  await page.getByLabel(/Tỉnh\/Thành phố/).fill('Hà Nội');
  await page.getByLabel(/Phường\/Xã/).fill('Ba Đình');
  await page.getByRole('button', { name: 'Kiểm tra địa chỉ' }).click();
  await expect(page.getByRole('button', { name: /Ba Đình, Hà Nội/ })).toBeVisible();
  await page.getByLabel('Khối lượng (g)').fill('500');
  await page.getByRole('button', { name: 'Sửa kiện hàng' }).click();
  for (const [label, value] of [
    ['Giá trị khai báo (đ)', '15000'],
    ['Dài (cm)', '10'],
    ['Rộng (cm)', '20'],
    ['Cao (cm)', '30'],
  ])
    await page.getByLabel(label).fill(value);
  await page.getByRole('button', { name: 'So sánh', exact: true }).click();
  await page.getByRole('button', { name: 'Chọn', exact: true }).click();
  const location = page.url();
  await expect(page.getByRole('link', { name: 'Chỉ đường' })).toHaveCount(2);
  const bundle = await page.locator('script').last().textContent();
  await page.route('**/shipping-options/compare?**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<html lang="vi"><div id="root"></div></html>',
    })
  );
  await page.getByRole('link', { name: 'Dùng', exact: true }).click();
  await expect(page).toHaveURL(/carrier_account_id=.*service_code=ECO&handoff=dropoff/);
  expect(new URL(page.url()).searchParams.get('compared_at')).toBe(at);
  expect(
    await page.evaluate(() =>
      Object.entries(sessionStorage)
        .filter(([key]) => key.startsWith('["quote-comparison"'))
        .map(([, value]) => value)
    )
  ).toEqual([String(quote.total_fee_vnd)]);
  await page.goBack();
  await expect(page).toHaveURL(location);
  await page.addScriptTag({ content: bundle! });
  await page.evaluate(() =>
    (window as unknown as { mountLedger: (at: string) => void }).mountLedger(window.location.href)
  );
  await expect(page.getByLabel('Khối lượng (g)')).toHaveValue('500');
  await expect(page.getByLabel('Kho gửi')).toHaveValue('wh');
});
