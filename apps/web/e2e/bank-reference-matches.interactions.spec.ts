import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const MATCH_ID = '22222222-2222-4222-8222-222222222222';
const LINE_ID = '33333333-3333-4333-8333-333333333333';
const ACCOUNT_ID = '44444444-4444-4444-8444-444444444444';
const STMT_IMPORT_ID = '55555555-5555-4555-8555-555555555555';
const USER_ID = '66666666-6666-4666-8666-666666666666';
const CID = '77777777-7777-4777-8777-777777777777';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { BankReferenceMatchesPanel } from './src/features/bank-reference-matches/BankReferenceMatchesPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/bank-reference-matches');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(BankReferenceMatchesPanel)
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = /\/api\/v1\/(bank-statements\/imports\/.*\/exact-matches|bank-reference-matches)/;

test('runs body-free exact match, lists links, unlinks with reason and note, and passes axe', async ({
  page,
}) => {
  let runSawBodyOrCt = false;

  await serve(
    page,
    (url, route) => {
      const req = route.request();
      if (url.pathname.endsWith('/exact-matches') && req.method() === 'POST') {
        if (req.postData() || req.headers()['content-type']) runSawBodyOrCt = true;
        return {
          status: 200,
          json: {
            data: {
              import_id: IMPORT_ID,
              match_kind: 'EXACT_REFERENCE',
              eligible_count: 2,
              matched_count: 1,
              already_matched_count: 0,
              unlinked_count: 0,
              ambiguous_count: 1,
              no_match_count: 0,
              outcomes: [
                {
                  row_number: 1,
                  transaction_id: 'FT20261206001',
                  outcome: 'MATCHED',
                  batch: {
                    carrier_account_id: ACCOUNT_ID,
                    carrier_statement_import_id: STMT_IMPORT_ID,
                    batch_ref: 'GHN-BATCH-01',
                  },
                },
                {
                  row_number: 2,
                  transaction_id: 'FT20261206002',
                  outcome: 'AMBIGUOUS',
                  batch: null,
                },
              ],
              outcomes_truncated: false,
            },
            meta: { correlation_id: CID },
          },
        };
      }
      if (url.pathname.endsWith('/bank-reference-matches') && req.method() === 'GET') {
        return {
          status: 200,
          json: {
            data: {
              items: [
                {
                  id: MATCH_ID,
                  bank_line_id: LINE_ID,
                  import_id: IMPORT_ID,
                  row_number: 1,
                  transaction_id: 'FT20261206001',
                  carrier_account_id: ACCOUNT_ID,
                  carrier_statement_import_id: STMT_IMPORT_ID,
                  batch_ref: 'GHN-BATCH-01',
                  match_kind: 'EXACT_REFERENCE',
                  matched_by: USER_ID,
                  created_at: '2026-12-06T01:00:00.000Z',
                },
              ],
              has_more: false,
            },
            meta: { correlation_id: CID },
          },
        };
      }
      if (
        url.pathname.endsWith(`/bank-reference-matches/${MATCH_ID}/unlink`) &&
        req.method() === 'POST'
      ) {
        return {
          status: 200,
          json: {
            data: {
              match_id: MATCH_ID,
              bank_line_id: LINE_ID,
              transaction_id: 'FT20261206001',
              carrier_account_id: ACCOUNT_ID,
              carrier_statement_import_id: STMT_IMPORT_ID,
              batch_ref: 'GHN-BATCH-01',
              match_kind: 'EXACT_REFERENCE',
              matched_by: USER_ID,
              matched_at: '2026-12-06T01:00:00.000Z',
              unlinked_by: USER_ID,
              unlinked_at: '2026-12-06T01:05:00.000Z',
              reason_code: 'WRONG_BATCH',
              note: 'Liên kết nhầm đợt thanh toán',
            },
            meta: { correlation_id: CID },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await page.getByLabel(/Mã bản nhập sao kê ngân hàng/).fill(IMPORT_ID);
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(page.getByRole('cell', { name: 'GHN-BATCH-01', exact: true })).toBeVisible();
  expect(runSawBodyOrCt).toBe(false);

  await page.getByLabel(/Mã bản nhập sao kê \(import_id\)/).fill(IMPORT_ID);
  await page.getByRole('button', { name: 'Tải danh sách liên kết' }).click();
  await expect(page.getByRole('button', { name: 'Hủy liên kết' })).toBeVisible();

  await page.getByRole('button', { name: 'Hủy liên kết' }).click();
  await page.getByLabel(/Ghi chú bắt buộc/).fill('Liên kết nhầm đợt thanh toán');
  await page.getByRole('button', { name: 'Xác nhận hủy liên kết' }).click();
  await expect(page.getByText(/Đã hủy liên kết giao dịch FT20261206001/)).toBeVisible();

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await page.getByLabel(/Mã bản nhập sao kê ngân hàng/).fill(IMPORT_ID);
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(page.getByText(/reconciliation:allocate_bank_receipt/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('a capability Ship Dễ switched off shows its own state, not the role 403', async ({
  page,
}) => {
  allow(page, 403);
  const off = failure(403, 'CAPABILITY_DISABLED');
  (off.json.error as Record<string, unknown>).capability = 'COD_BANK_RECONCILIATION';
  await serve(page, () => off, { match: API_MATCH });

  await page.getByLabel(/Mã bản nhập sao kê ngân hàng/).fill(IMPORT_ID);
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(page.getByTestId('state-capability-off')).toContainText(
    'Ship Dễ đã tắt tính năng “Đối soát ngân hàng COD” cho cửa hàng'
  );
  await expect(page.getByText(/reconciliation:allocate_bank_receipt/)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel(/Mã bản nhập sao kê ngân hàng/).fill(IMPORT_ID);
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('marks and focuses the rejected field on an invalid submit, then clears the mark', async ({
  page,
}) => {
  let apiCalls = 0;
  await serve(
    page,
    () => {
      apiCalls += 1;
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  const runImport = page.getByLabel('Mã bản nhập sao kê ngân hàng (UUID)');
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(runImport).toHaveAttribute('aria-invalid', 'true');
  await expect(runImport).toHaveAttribute('aria-describedby', 'bnk01-run-error');
  await expect(runImport).toBeFocused();
  await runImport.fill(IMPORT_ID);
  await expect(runImport).not.toHaveAttribute('aria-invalid', 'true');

  const listImport = page.getByLabel('Mã bản nhập sao kê (import_id)');
  await page.getByRole('button', { name: 'Tải danh sách liên kết' }).click();
  await expect(listImport).toHaveAttribute('aria-invalid', 'true');
  await expect(listImport).toHaveAttribute('aria-describedby', 'bnk01-list-error');
  await expect(listImport).toBeFocused();
  expect(apiCalls).toBe(0);
});
