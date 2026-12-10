import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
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

let styles: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  styles = (await postcss([tailwind({ base: process.cwd() })]).process(source, { from })).css;
});

const OTHER_ACCOUNT_ID = '88888888-8888-4888-8888-888888888888';
const OTHER_IMPORT_ID = '99999999-9999-4999-8999-999999999999';
const TRANSACTION_ID = 'TXN-001';
const BATCH_REF = 'GHN-B01';

const candidate = {
  carrier_account_id: ACCOUNT_ID,
  carrier_code: 'GHN',
  carrier_statement_import_id: CARRIER_IMPORT_ID,
  batch_ref: BATCH_REF,
  batch_date: '2026-12-04',
  days_after_batch: 1,
  counterparty: 'MATCH',
  confidence: 'HIGH',
};
const line = {
  row_number: 1,
  transaction_id: TRANSACTION_ID,
  posted_at: '2026-12-05T08:00:00.000Z',
  amount_vnd: 1250000,
  counterparty_name_masked: 'C*** T*** G*** H*** N***',
  candidates_truncated: false,
  candidates: [candidate, { ...candidate, carrier_account_id: OTHER_ACCOUNT_ID }],
};
const list = (lines = [line], importId = IMPORT_ID) => ({
  import_id: importId,
  requires_confirmation: true,
  eligible_line_count: lines.length,
  suggested_line_count: lines.length,
  lines_truncated: false,
  lines,
});
const confirmation = {
  decision: 'CONFIRM',
  replayed: false,
  bank_line_id: LINE_ID,
  transaction_id: TRANSACTION_ID,
  carrier_account_id: OTHER_ACCOUNT_ID,
  carrier_statement_import_id: CARRIER_IMPORT_ID,
  batch_ref: BATCH_REF,
  match_id: MATCH_ID,
  rejection_id: null,
  reason_code: null,
  decided_by: USER_ID,
  decided_at: '2026-12-06T01:55:00.000Z',
};
const ok = (data: unknown) => ({
  status: 200,
  json: { data, meta: { correlation_id: 'corr-bnk02' } },
});
const emptyMessage = 'Không còn dòng giao dịch nào cần xác nhận gợi ý cho bản nhập sao kê này.';

test('distinguishes two accounts with the same batch and confirms only the explicitly selected account', async ({
  page,
}) => {
  const decisions: unknown[] = [];
  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'GET') return ok(list(decisions.length ? [] : [line]));
      decisions.push(req.postDataJSON());
      return ok(confirmation);
    },
    { match: API_MATCH }
  );

  const first = page.getByRole('row').filter({ hasText: ACCOUNT_ID });
  const second = page.getByRole('row').filter({ hasText: OTHER_ACCOUNT_ID });
  await expect(first.getByText('GHN · GHN-B01')).toBeVisible();
  await expect(first.getByText('Cao', { exact: true })).toBeVisible();
  await expect(first.getByText('HIGH', { exact: true })).toHaveCount(0);
  await expect(
    second.getByRole('cell', { name: 'Khớp viết tắt người chuyển', exact: true })
  ).toBeVisible();

  const review = second.getByRole('button', { name: 'Kiểm tra ghép' });
  const dialog = page.getByRole('dialog', { name: 'Xác nhận ghép giao dịch' });
  await review.click();
  await expect(dialog.getByText(OTHER_ACCOUNT_ID)).toBeVisible();
  await expect(dialog.getByText(TRANSACTION_ID)).toBeVisible();
  expect(decisions).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(review).toBeFocused();
  await review.click();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await dialog.getByRole('button', { name: 'Xác nhận ghép', exact: true }).click();
  await expect(page.getByText('Đã xác nhận ghép dòng 1 với bảng kê GHN-B01.')).toBeVisible();
  await expect(page.getByText(emptyMessage)).toBeVisible();
  expect(decisions).toEqual([
    {
      transaction_id: TRANSACTION_ID,
      carrier_account_id: OTHER_ACCOUNT_ID,
      batch_ref: BATCH_REF,
      decision: 'CONFIRM',
    },
  ]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('stacks candidates on mobile and filters without another request', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addStyleTag({ content: styles });
  const calls: string[] = [];
  await serve(
    page,
    (_url, route) => {
      calls.push(route.request().method());
      return ok(
        list([
          {
            ...line,
            candidates: [
              candidate,
              { ...candidate, carrier_account_id: OTHER_ACCOUNT_ID, confidence: 'MEDIUM' },
            ],
          },
        ])
      );
    },
    { match: API_MATCH }
  );

  const first = page.getByRole('row').filter({ hasText: ACCOUNT_ID });
  const second = page.getByRole('row').filter({ hasText: OTHER_ACCOUNT_ID });
  await expect(first).toHaveCSS('display', 'grid');
  await expect(second.getByRole('button', { name: 'Kiểm tra ghép' })).toBeVisible();
  await expect(second.getByText('Trung bình', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByLabel('Độ tin cậy', { exact: true }).selectOption('HIGH');
  await expect(first).toBeVisible();
  await expect(second).toHaveCount(0);
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect(second).toBeVisible();
  expect(calls).toEqual(['GET']);
});

test('does not render well-formed suggestions for a different bank import', async ({ page }) => {
  await serve(page, () => ok(list([line], OTHER_IMPORT_ID)), { match: API_MATCH });
  await expect(
    page.getByText('Không thể tải danh sách gợi ý ghép sao kê cho bản nhập này.')
  ).toBeVisible();
  await expect(page.getByText(TRANSACTION_ID)).toHaveCount(0);
});

test('refreshes the scoped list once after a mismatched confirmation without reposting or showing success', async ({
  page,
}) => {
  const calls: string[] = [];
  await serve(
    page,
    (_url, route) => {
      const method = route.request().method();
      calls.push(method);
      if (method === 'GET') return ok(list(calls.length === 1 ? [line] : []));
      return ok({ ...confirmation, carrier_account_id: ACCOUNT_ID });
    },
    { match: API_MATCH }
  );

  const row = page.getByRole('row').filter({ hasText: OTHER_ACCOUNT_ID });
  await row.getByRole('button', { name: 'Kiểm tra ghép' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Xác nhận ghép', exact: true })
    .click();
  await expect(page.getByText(emptyMessage)).toBeVisible();
  await expect(page.getByText(/Chưa xác định quyết định đã được ghi nhận hay chưa/)).toBeVisible();
  await expect(page.getByText('Đã xác nhận ghép dòng 1 với bảng kê GHN-B01.')).toHaveCount(0);
  expect(calls).toEqual(['GET', 'POST', 'GET']);
});

test('rejects the identified account with the selected reason and keeps the other candidate', async ({
  page,
}) => {
  const decisions: unknown[] = [];
  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'GET')
        return ok(list(decisions.length ? [{ ...line, candidates: [candidate] }] : [line]));
      decisions.push(req.postDataJSON());
      return ok({
        ...confirmation,
        decision: 'REJECT',
        match_id: null,
        rejection_id: MATCH_ID,
        reason_code: 'OTHER',
      });
    },
    { match: API_MATCH }
  );

  const row = page.getByRole('row').filter({ hasText: OTHER_ACCOUNT_ID });
  await row.getByRole('button', { name: 'Từ chối', exact: true }).click();
  await row.getByLabel('Lý do từ chối').selectOption('OTHER');
  await row.getByRole('button', { name: 'Gửi từ chối' }).click();
  await expect(
    page.getByText('Đã từ chối gợi ý bảng kê GHN-B01 cho dòng 1. Lý do: Lý do khác.')
  ).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: ACCOUNT_ID })).toBeVisible();
  expect(decisions).toEqual([
    {
      transaction_id: TRANSACTION_ID,
      carrier_account_id: OTHER_ACCOUNT_ID,
      batch_ref: BATCH_REF,
      decision: 'REJECT',
      reason_code: 'OTHER',
    },
  ]);
});
test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  const denied = page.getByTestId('state-forbidden');
  await expect(
    denied.getByRole('heading', { name: 'Bạn chưa có quyền phân bổ tiền ngân hàng' })
  ).toBeVisible();
  await expect(denied).not.toContainText('reconciliation:allocate_bank_receipt');
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
