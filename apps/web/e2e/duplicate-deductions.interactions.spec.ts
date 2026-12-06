import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const LINE_1 = '33333333-3333-4333-8333-333333333333';
const LINE_2 = '44444444-4444-4444-8444-444444444444';
const LINE_3 = '55555555-5555-4555-8555-555555555555';
const LINE_4 = '66666666-6666-4666-8666-666666666666';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { DuplicateDeductionsPanel } from './src/features/duplicate-deductions/DuplicateDeductionsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/imports/${IMPORT_ID}/duplicate-deductions');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(DuplicateDeductionsPanel, { importId: '${IMPORT_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = new RegExp(
  `/api/v1/carrier-statements/imports/${IMPORT_ID}/duplicate-deductions$`
);

const REPORT_RESPONSE = {
  data: {
    import_id: IMPORT_ID,
    carrier_account_id: ACCOUNT_ID,
    revision: 2,
    import_status: 'STAGED',
    rule_version: 1,
    line_count: 100,
    scanned_line_count: 98,
    excluded_line_count: 2,
    finding_count: 2,
    suspected_repeat_total_vnd: 35000,
    findings: [
      {
        waybill: 'GHN555666',
        fee_component: 'BASE',
        kind: 'IDENTICAL_LINE',
        occurrence_count: 2,
        charged_total_vnd: 50000,
        suspected_repeat_vnd: 25000,
        entries: [
          {
            line_id: LINE_1,
            row_number: 5,
            batch_ref: 'B-01',
            reported_on: '2026-12-04',
            amount_vnd: 25000,
            raw_sha256: HASH_A,
            occurrence: 'FIRST',
          },
          {
            line_id: LINE_2,
            row_number: 19,
            batch_ref: 'B-02',
            reported_on: '2026-12-05',
            amount_vnd: 25000,
            raw_sha256: HASH_A,
            occurrence: 'REPEAT',
          },
        ],
        entries_truncated: false,
      },
      {
        waybill: 'GHN777888',
        fee_component: 'SURCHARGE',
        kind: 'DIFFERENT_AMOUNT',
        occurrence_count: 2,
        charged_total_vnd: 22000,
        suspected_repeat_vnd: 10000,
        entries: [
          {
            line_id: LINE_3,
            row_number: 30,
            batch_ref: 'B-01',
            reported_on: '2026-12-04',
            amount_vnd: 12000,
            raw_sha256: HASH_A,
            occurrence: 'FIRST',
          },
          {
            line_id: LINE_4,
            row_number: 44,
            batch_ref: 'B-02',
            reported_on: '2026-12-05',
            amount_vnd: 10000,
            raw_sha256: HASH_B,
            occurrence: 'REPEAT',
          },
        ],
        entries_truncated: false,
      },
    ],
    findings_truncated: false,
  },
  meta: { correlation_id: 'corr-dup-1' },
};

test('renders duplicate deduction findings with line ledger, filters by fee component, and passes axe', async ({
  page,
}) => {
  await serve(page, () => ({ status: 200, json: REPORT_RESPONSE }), { match: API_MATCH });

  await expect(page.getByText('Bản nhập phiên bản #2')).toBeVisible();
  await expect(page.getByText(/35\.000\s*[₫đ]/).first()).toBeVisible();
  await expect(page.getByText('GHN555666 · Cước chính')).toBeVisible();
  await expect(page.getByText('GHN777888 · Phụ phí')).toBeVisible();

  await page.getByLabel('Thành phần phí').selectOption('SURCHARGE');
  await expect(page.getByText('GHN777888 · Phụ phí')).toBeVisible();
  await expect(page.getByText('GHN555666 · Cước chính')).toHaveCount(0);

  await page.getByLabel('Thành phần phí').selectOption('INSURANCE');
  await expect(page.getByText('Không có phát hiện nào khớp với bộ lọc đang chọn.')).toBeVisible();
  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await expect(page.getByText('GHN555666 · Cước chính')).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('fails closed when API returns synthetic/mismatched import_id payload', async ({ page }) => {
  await serve(
    page,
    () => ({
      status: 200,
      json: {
        ...REPORT_RESPONSE,
        data: {
          ...REPORT_RESPONSE.data,
          import_id: '99999999-9999-4999-8999-999999999999',
        },
      },
    }),
    { match: API_MATCH }
  );

  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(
    page.getByText('Dữ liệu phát hiện khấu trừ lặp trả về không đúng hợp đồng.')
  ).toBeVisible();
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(
    page.getByText('Vai trò của bạn chưa được cấp quyền chạy và xem kiểm toán khấu trừ lặp.')
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
