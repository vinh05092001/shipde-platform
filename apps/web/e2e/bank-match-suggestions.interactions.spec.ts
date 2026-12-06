import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const CARRIER_IMPORT_ID = '33333333-3333-4333-8333-333333333333';
const LINE_ID = '44444444-4444-4444-8444-444444444444';
const MATCH_ID = '55555555-5555-4555-8555-555555555555';
const USER_ID = '66666666-6666-4666-8666-666666666666';
const API_MATCH = new RegExp(`/api/v1/bank-statements/imports/${IMPORT_ID}/match-suggestions`);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { BankMatchSuggestionsPanel } from './src/features/bank-match-suggestions/BankMatchSuggestionsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/reconciliation/bank-statements/${IMPORT_ID}/match-suggestions');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><BankMatchSuggestionsPanel importId="${IMPORT_ID}" /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('renders suggestions with signals, confirms a suggestion without reason_code, reloads, and passes axe', async ({
  page,
}) => {
  let confirmed = false;
  let capturedDecision: Record<string, unknown> | null = null;

  await serve(
    page,
    (url, route) => {
      const req = route.request();
      if (url.pathname.endsWith('/match-suggestions') && req.method() === 'GET') {
        return {
          status: 200,
          json: {
            data: {
              import_id: IMPORT_ID,
              requires_confirmation: true,
              eligible_line_count: confirmed ? 0 : 1,
              suggested_line_count: confirmed ? 0 : 1,
              lines_truncated: false,
              lines: confirmed
                ? []
                : [
                    {
                      row_number: 1,
                      transaction_id: 'TXN-001',
                      posted_at: '2026-12-05T08:00:00.000Z',
                      amount_vnd: 1250000,
                      counterparty_name_masked: 'C*** T*** G*** H*** N***',
                      candidates_truncated: false,
                      candidates: [
                        {
                          carrier_account_id: ACCOUNT_ID,
                          carrier_code: 'GHN',
                          carrier_statement_import_id: CARRIER_IMPORT_ID,
                          batch_ref: 'GHN-B01',
                          batch_date: '2026-12-04',
                          days_after_batch: 1,
                          counterparty: 'MATCH',
                          confidence: 'HIGH',
                        },
                      ],
                    },
                  ],
            },
            meta: { correlation_id: 'corr-bnk02-list' },
          },
        };
      }
      if (url.pathname.endsWith('/decisions') && req.method() === 'POST') {
        capturedDecision = req.postDataJSON() as Record<string, unknown>;
        confirmed = true;
        return {
          status: 200,
          json: {
            data: {
              decision: 'CONFIRM',
              replayed: false,
              bank_line_id: LINE_ID,
              transaction_id: 'TXN-001',
              carrier_account_id: ACCOUNT_ID,
              carrier_statement_import_id: CARRIER_IMPORT_ID,
              batch_ref: 'GHN-B01',
              match_id: MATCH_ID,
              rejection_id: null,
              reason_code: null,
              decided_by: USER_ID,
              decided_at: '2026-12-06T01:55:00.000Z',
            },
            meta: { correlation_id: 'corr-bnk02-confirm' },
          },
        };
      }
      return { status: 404, json: {} };
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('GHN · GHN-B01')).toBeVisible();
  await expect(page.getByText('Khớp viết tắt người chuyển')).toBeVisible();
  await page.getByRole('button', { name: 'Xác nhận ghép' }).click();

  await expect(page.getByText(/Đã xác nhận ghép giao dịch TXN-001/)).toBeVisible();
  await expect(
    page.getByText('Không còn dòng giao dịch nào cần xác nhận gợi ý cho bản nhập sao kê này.')
  ).toBeVisible();
  expect(capturedDecision).toEqual({
    transaction_id: 'TXN-001',
    carrier_account_id: ACCOUNT_ID,
    batch_ref: 'GHN-B01',
    decision: 'CONFIRM',
  });

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(page.getByText(/reconciliation:allocate_bank_receipt/i)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
