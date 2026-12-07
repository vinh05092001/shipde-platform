import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const CID = '33333333-3333-4333-8333-333333333333';
const SHA = 'a'.repeat(64);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { BankStatementsPanel } from './src/features/bank-statements/BankStatementsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/bank-statements');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(BankStatementsPanel)
      )
    )
  );
};`;

registerLedgerHarness(APP);

const IMPORT_SUMMARY = {
  id: IMPORT_ID,
  revision: 1,
  status: 'STAGED',
  file_name: 'vcb-2026-12.csv',
  file_size_bytes: 256,
  file_sha256: SHA,
  mapping_version: 1,
  normalization_version: 1,
  line_count: 2,
  error_line_count: 0,
  warning_line_count: 1,
  duplicate_line_count: 1,
  candidate_line_count: 1,
  created_by: USER_ID,
  created_at: '2026-12-06T01:00:00.000Z',
};

const IMPORT_DETAIL = {
  ...IMPORT_SUMMARY,
  issues: [
    {
      row_number: 2,
      field: 'transaction_id',
      code: 'DUPLICATE_TRANSACTION',
      severity: 'WARNING',
    },
  ],
  issues_truncated: false,
};

const LINES_ALL = [
  {
    row_number: 1,
    status: 'VALID',
    transaction_id: 'FT20261206001',
    posted_at: '2026-12-06T02:00:00.000Z',
    amount_vnd: 1500000,
    direction: 'CREDIT',
    transfer_reference: 'GHN-BATCH-01',
    counterparty_name_masked: 'G*** H*** N***',
    is_duplicate: false,
    raw_sha256: SHA,
    canonical_sha256: SHA,
    raw_payload: { transaction_id: 'FT20261206001' },
    issues: [],
  },
  {
    row_number: 2,
    status: 'WARNING',
    transaction_id: 'FT20261206001',
    posted_at: '2026-12-06T02:00:00.000Z',
    amount_vnd: 1500000,
    direction: 'CREDIT',
    transfer_reference: 'GHN-BATCH-01',
    counterparty_name_masked: 'G*** H*** N***',
    is_duplicate: true,
    raw_sha256: SHA,
    canonical_sha256: SHA,
    raw_payload: { transaction_id: 'FT20261206001' },
    issues: [
      {
        field: 'transaction_id',
        code: 'DUPLICATE_TRANSACTION',
        severity: 'WARNING',
      },
    ],
  },
];

const API_MATCH = /\/api\/v1\/bank-statements\/imports/;

test('uploads, inspects masked lines with filters, promotes body-free, and passes axe', async ({
  page,
}) => {
  let uploaded = false;
  let promoteBodySawContent = false;

  await serve(
    page,
    (url, route) => {
      const req = route.request();
      const method = req.method();
      if (url.pathname.endsWith('/bank-statements/imports') && method === 'GET') {
        return {
          status: 200,
          json: {
            data: { items: uploaded ? [IMPORT_SUMMARY] : [], next_cursor: null },
            meta: { correlation_id: CID },
          },
        };
      }
      if (url.pathname.endsWith('/bank-statements/imports') && method === 'POST') {
        uploaded = true;
        return {
          status: 201,
          json: { data: IMPORT_DETAIL, meta: { correlation_id: CID } },
        };
      }
      if (url.pathname.endsWith(`/bank-statements/imports/${IMPORT_ID}`) && method === 'GET') {
        return {
          status: 200,
          json: { data: IMPORT_DETAIL, meta: { correlation_id: CID } },
        };
      }
      if (
        url.pathname.endsWith(`/bank-statements/imports/${IMPORT_ID}/lines`) &&
        method === 'GET'
      ) {
        const statusParam = url.searchParams.get('status');
        const filtered = statusParam
          ? LINES_ALL.filter((l) => l.status === statusParam)
          : LINES_ALL;
        return {
          status: 200,
          json: {
            data: { import_id: IMPORT_ID, items: filtered, next_cursor: null },
            meta: { correlation_id: CID },
          },
        };
      }
      if (
        url.pathname.endsWith(`/bank-statements/imports/${IMPORT_ID}/promotion`) &&
        method === 'POST'
      ) {
        if (req.postData() || req.headers()['content-type']) {
          promoteBodySawContent = true;
        }
        return {
          status: 201,
          json: {
            data: {
              import_id: IMPORT_ID,
              revision: 1,
              raw_source_file_id: null,
              transaction_count: 1,
              credit_transaction_count: 1,
              debit_transaction_count: 0,
              duplicate_line_count: 1,
              promoted_by: USER_ID,
              promoted_at: '2026-12-06T02:10:00.000Z',
            },
            meta: { correlation_id: CID },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('Chưa có bản nhập sao kê ngân hàng nào.')).toBeVisible();

  await page.getByRole('button', { name: 'Nạp sao kê ngân hàng' }).click();
  await expect(page.getByText(/Đã nạp phiên bản #1 \(STAGED\)/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Lịch sử nhập sao kê ngân hàng' })).toHaveAttribute(
    'tabindex',
    '0'
  );
  await expect(page.getByRole('region', { name: 'Các dòng sao kê ngân hàng' })).toHaveAttribute(
    'tabindex',
    '0'
  );
  await expect(page.getByRole('cell', { name: 'G*** H*** N***' }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: /1\.500\.000\s*[₫đ]/ }).first()).toBeVisible();

  await page.getByLabel('Trạng thái dòng').selectOption('WARNING');
  await page.getByRole('button', { name: 'Lọc dòng sao kê' }).click();
  await expect(
    page.getByRole('cell', { name: 'transaction_id: DUPLICATE_TRANSACTION' })
  ).toBeVisible();

  await page.getByRole('button', { name: 'Chốt sang giao dịch ngân hàng' }).click();
  await expect(page.getByText(/Đã chốt phiên bản #1 thành 1 giao dịch ngân hàng/)).toBeVisible();
  expect(promoteBodySawContent).toBe(false);

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(page.getByText(/reconciliation:import_settlement_bank/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
