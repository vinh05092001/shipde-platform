import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const STATEMENT_ID = '22222222-2222-4222-8222-222222222222';
const ROW_1_ID = '33333333-3333-4333-8333-333333333333';
const ROW_2_ID = '44444444-4444-4444-8444-444444444444';
const ACCOUNT_ID = '55555555-5555-4555-8555-555555555555';
const FILE_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { CodDrillDownPanel } from './src/features/cod-drill-down/CodDrillDownPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/cod-ledger/${SHIPMENT_ID}/drill-down');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(CodDrillDownPanel, { shipmentId: '${SHIPMENT_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = new RegExp(`/api/v1/cod-ledger/${SHIPMENT_ID}/drill-down$`);

const DRILL_DOWN_RESPONSE = {
  data: {
    summary: {
      shipment_id: SHIPMENT_ID,
      tracking_code: 'GHN123456',
      order_code: 'DH-1001',
      carrier_code: 'GHN',
      delivered_at: '2026-12-02T03:00:00.000Z',
      expected_cod_vnd: 250000,
      carrier_reported_cod_vnd: 200000,
      difference_vnd: -50000,
      statement_count: 1,
      statement_reports: [{ statement_id: STATEMENT_ID, carrier_reported_cod_vnd: 200000 }],
      state: 'SHORT',
    },
    rule: {
      rule_id: 'FEAT-COD-01/D5',
      counted_match_status: 'MATCHED_EXACT',
      counted_row_count: 1,
      excluded_row_count: 1,
    },
    source_rows: [
      {
        statement_row_id: ROW_1_ID,
        statement_id: STATEMENT_ID,
        line_number: 12,
        tracking_code: 'GHN123456',
        order_code: 'DH-1001',
        fee_type: 'COD',
        cod_collected_vnd: 200000,
        cod_paid_at: '2026-12-03',
        match_status: 'MATCHED_EXACT',
        counted: true,
        evidence: {
          carrier_account_id: ACCOUNT_ID,
          period_start: '2026-12-01',
          period_end: '2026-12-05',
          file_sha256: FILE_SHA,
          statement_status: 'PROCESSED',
          imported_at: '2026-12-04T02:00:00.000Z',
        },
      },
      {
        statement_row_id: ROW_2_ID,
        statement_id: STATEMENT_ID,
        line_number: 18,
        tracking_code: 'GHN123456',
        order_code: null,
        fee_type: 'COD',
        cod_collected_vnd: 50000,
        cod_paid_at: null,
        match_status: 'MATCHED_FUZZY',
        counted: false,
        evidence: {
          carrier_account_id: ACCOUNT_ID,
          period_start: '2026-12-01',
          period_end: '2026-12-05',
          file_sha256: FILE_SHA,
          statement_status: 'PROCESSED',
          imported_at: '2026-12-04T02:00:00.000Z',
        },
      },
    ],
    source_rows_truncated: false,
  },
  meta: { correlation_id: 'corr-cod-drill-1' },
};

test('renders SHORT summary, FEAT-COD-01/D5 rule counts, exact vs excluded fuzzy rows with SHA-256, and passes axe', async ({
  page,
}) => {
  const seen = await serve(
    page,
    (url) => {
      expect(url.search).toBe('');
      return { status: 200, json: DRILL_DOWN_RESPONSE };
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('GHN123456 · Đơn DH-1001')).toBeVisible();
  await expect(page.getByText('Hãng báo thiếu')).toBeVisible();
  await expect(page.getByText('Chỉ tính dòng khớp chính xác', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Tính vào tổng: 1 dòng · Loại trừ: 1 dòng', { exact: true })
  ).toBeVisible();
  await expect(page.getByText('FEAT-COD-01/D5', { exact: true })).toBeHidden();
  await expect(page.getByText('MATCHED_EXACT', { exact: true })).toHaveCount(0);
  await expect(page.getByText('PROCESSED', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Đã xử lý', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Tiền thu hộ', { exact: true })).toHaveCount(2);
  await expect(page.getByText(/250\.000\s*[₫đ]/).first()).toBeVisible();
  await expect(page.getByText(/-50\.000\s*[₫đ]/).first()).toBeVisible();
  await expect(page.getByText('Đã tính vào tổng')).toBeVisible();
  await expect(page.getByText('Loại trừ (chỉ lưu bằng chứng)')).toBeVisible();
  await expect(page.getByText(FILE_SHA).first()).toBeVisible();
  const sourceTable = page.getByRole('region', { name: 'Bảng đối chiếu dòng nguồn COD' });
  await expect(sourceTable.getByRole('table')).toBeVisible();
  await page.getByRole('button', { name: 'Tải lại dữ liệu nguồn' }).focus();
  await page.keyboard.press('Tab');
  const technical = page.getByText('Chi tiết kỹ thuật', { exact: true });
  await expect(technical).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('FEAT-COD-01/D5', { exact: true })).toBeVisible();
  await expect(page.getByText('corr-cod-drill-1', { exact: true })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(sourceTable).toBeFocused();
  expect(seen).toHaveLength(1);

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('reload keeps the active screen session token even if localStorage token changes in another tab', async ({
  page,
}) => {
  const authHeaders: string[] = [];
  await serve(
    page,
    (_url, route) => {
      authHeaders.push(route.request().headers().authorization ?? '');
      return { status: 200, json: DRILL_DOWN_RESPONSE };
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('GHN123456 · Đơn DH-1001')).toBeVisible();
  const originalToken = await page.evaluate(() => window.localStorage.getItem('shipde_token'));
  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'other-tab-account-token');
  });

  await page.getByRole('button', { name: 'Tải lại dữ liệu nguồn' }).click();
  await expect.poll(() => authHeaders.length).toBe(2);
  expect(authHeaders).toEqual([`Bearer ${originalToken}`, `Bearer ${originalToken}`]);
});

test('shows safe 403 forbidden panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(
    page.getByText('Vai trò của bạn chưa được cấp quyền xem chi tiết truy xuất nguồn sổ COD.')
  ).toBeVisible();
  const denied = page.getByTestId('state-forbidden');
  const reference = denied.getByText('corr-403', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await denied.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toBeVisible();
  const reference = signedOut.getByText('corr-401', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
