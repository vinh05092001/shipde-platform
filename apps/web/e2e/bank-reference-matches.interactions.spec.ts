import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  allow,
  failure,
  registerLedgerHarness,
  SECRET,
  serve,
  serveAccountOptions,
} from './cod-ledger-harness';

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

let styles: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  styles = (await postcss([tailwind({ base: process.cwd() })]).process(source, { from })).css;
});

test.beforeEach(async ({ page }) => {
  await page.addStyleTag({ content: styles });
  await page.route('**/api/v1/bank-statements/imports?*', (route) =>
    route.fulfill({
      json: {
        data: {
          items: [
            {
              id: IMPORT_ID,
              revision: 3,
              status: 'STAGED',
              file_name: 'thang-12.csv',
              file_size_bytes: 256,
              file_sha256: 'a'.repeat(64),
              mapping_version: 1,
              normalization_version: 1,
              line_count: 2,
              error_line_count: 0,
              warning_line_count: 0,
              duplicate_line_count: 0,
              candidate_line_count: 2,
              created_by: USER_ID,
              created_at: '2026-12-06T01:00:00.000Z',
            },
          ],
          next_cursor: null,
        },
        meta: { correlation_id: CID },
      },
    })
  );
});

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
        expect(url.pathname).toContain(`/imports/${IMPORT_ID}/exact-matches`);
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
        expect([...url.searchParams]).toEqual([['import_id', IMPORT_ID]]);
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
        expect(req.postDataJSON()).toEqual({
          reason_code: 'WRONG_BATCH',
          note: 'Liên kết nhầm đợt thanh toán',
        });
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

  await page
    .getByRole('combobox', { name: 'Sao kê cần ghép' })
    .selectOption({ label: 'thang-12.csv · Lần nhập 3' });
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(page.getByRole('cell', { name: 'GHN-BATCH-01', exact: true })).toBeVisible();
  expect(runSawBodyOrCt).toBe(false);

  await page.getByRole('button', { name: /Trùng tham chiếu/ }).click();
  await expect(page.getByRole('radio', { name: 'Trùng tham chiếu 1' })).toBeChecked();
  await expect(page.getByRole('cell', { name: 'FT20261206002' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'FT20261206001' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Mới ghép 1' }).check();
  await expect(page.getByRole('cell', { name: 'FT20261206002' })).toHaveCount(0);
  const search = page.getByRole('textbox', { name: 'Tìm giao dịch' });
  await search.fill('không khớp');
  await expect(page.getByRole('cell', { name: 'FT20261206001' })).toBeVisible();
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: 'Không có dòng phù hợp' })).toBeVisible();
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'FT20261206001' })).toBeVisible();

  await page.getByLabel('Sao kê cần tra cứu').selectOption(IMPORT_ID);
  await page.getByRole('button', { name: 'Tra cứu liên kết' }).click();
  await expect(page.getByRole('button', { name: 'Hủy liên kết' })).toBeVisible();

  const results = page.getByRole('table', { name: 'Liên kết tham chiếu' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('main.console-page')).toHaveCSS('padding-left', '24px');
  await expect(results.locator('tbody tr')).toHaveCSS('display', 'table-row');
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
    ).violations
  ).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('main.console-page')).toHaveCSS('padding-left', '16px');
  await expect(results.locator('tbody tr')).toHaveCSS('display', 'grid');
  await expect(
    page.getByRole('table', { name: 'Kết quả ghép theo dòng' }).locator('tbody tr').first()
  ).toHaveCSS('display', 'grid');
  expect(
    await page
      .locator('main')
      .last()
      .evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  await expect(page.getByText(CID, { exact: true }).first()).toBeHidden();
  const technical = page.getByText('Chi tiết kỹ thuật', { exact: true }).first();
  await technical.click();
  await expect(page.getByText(CID, { exact: true }).first()).toBeVisible();
  await technical.click();
  await page.getByRole('button', { name: 'Hủy liên kết' }).click();
  await page.getByLabel(/Ghi chú bắt buộc/).fill('Liên kết nhầm đợt thanh toán');
  await page.getByRole('button', { name: 'Xác nhận hủy liên kết' }).click();
  await expect(page.getByText(/Đã hủy liên kết giao dịch FT20261206001/)).toBeVisible();

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await page.getByLabel('Sao kê cần ghép').selectOption(IMPORT_ID);
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(
    page.getByRole('heading', { name: 'Bạn chưa có quyền ghép tham chiếu' })
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('a capability Ship Dễ switched off shows its own state, not the role 403', async ({
  page,
}) => {
  allow(page, 403);
  const off = failure(403, 'CAPABILITY_DISABLED');
  (off.json.error as Record<string, unknown>).capability = 'COD_BANK_RECONCILIATION';
  await serve(page, () => off, { match: API_MATCH });

  await page.getByLabel('Sao kê cần ghép').selectOption(IMPORT_ID);
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(page.getByTestId('state-capability-off')).toContainText(
    'Ship Dễ đã tắt tính năng “Đối soát ngân hàng COD” cho cửa hàng'
  );
  await expect(
    page.getByRole('heading', { name: 'Bạn chưa có quyền ghép tham chiếu' })
  ).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel('Sao kê cần ghép').selectOption(IMPORT_ID);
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

  const runImport = page.getByLabel('Sao kê cần ghép');
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(runImport).toHaveAttribute('aria-invalid', 'true');
  await expect(runImport).toHaveAttribute('aria-describedby', 'bnk01-run-error');
  await expect(runImport).toBeFocused();
  await runImport.selectOption(IMPORT_ID);
  await expect(runImport).not.toHaveAttribute('aria-invalid', 'true');

  const listImport = page.getByLabel('Sao kê cần tra cứu');
  await page.getByRole('button', { name: 'Tra cứu liên kết' }).click();
  await expect(listImport).toHaveAttribute('aria-invalid', 'true');
  await expect(listImport).toHaveAttribute('aria-describedby', 'bnk01-list-error');
  await expect(listImport).toBeFocused();
  expect(apiCalls).toBe(0);
});
test('looks up by a listed or historical account and exact batch reference', async ({ page }) => {
  // An otherwise successful options read need not include a historical account.
  await serveAccountOptions(page, [], {
    json: {
      data: [IMPORT_ID, MATCH_ID].map((id) => ({
        id,
        carrier_code: 'GHN',
        alias: 'Kho miền Nam',
        environment: 'production',
        permission_profile: 'ACTION',
        status: 'ACTIVE',
        warehouse_id: null,
      })),
      meta: { correlation_id: CID },
    },
  });
  const seen = await serve(
    page,
    () => ({ json: { data: { items: [], has_more: false }, meta: { correlation_id: CID } } }),
    { match: API_MATCH }
  );
  await page.getByRole('button', { name: 'Theo đợt đối soát' }).click();
  const account = page.getByRole('combobox', { name: 'Tài khoản hãng' });
  await expect(account.locator(`option[value="${ACCOUNT_ID}"]`)).toHaveCount(0);
  await account.selectOption(IMPORT_ID);
  await page.getByLabel('Mã đợt đối soát').fill('GHN-D12');
  await page.getByLabel('Mã đợt đối soát').press('Enter');
  await expect(page.getByRole('heading', { name: 'Chưa có liên kết' })).toBeVisible();
  expect([...seen[0].searchParams]).toEqual([
    ['carrier_account_id', IMPORT_ID],
    ['batch_ref', 'GHN-D12'],
  ]);
  await page.getByRole('button', { name: 'Đổi điều kiện tra cứu' }).click();
  await expect(account).toBeFocused();

  await page.getByRole('button', { name: 'Dùng mã khác' }).click();
  await page.getByRole('textbox', { name: 'Tài khoản hãng' }).fill(ACCOUNT_ID);
  await page.getByLabel('Mã đợt đối soát').press('Enter');
  await expect.poll(() => seen.length).toBe(2);
  await expect(page.getByRole('heading', { name: 'Chưa có liên kết' })).toBeVisible();
  expect([...seen[1].searchParams]).toEqual([
    ['carrier_account_id', ACCOUNT_ID],
    ['batch_ref', 'GHN-D12'],
  ]);
  await page.getByRole('button', { name: 'Chọn từ danh sách' }).click();
  await expect(account.locator(`option[value="${IMPORT_ID}"]`)).toHaveText(
    'GHN · Kho miền Nam · Thực tế · Mục 1'
  );
  await expect(account.locator(`option[value="${MATCH_ID}"]`)).toHaveText(
    'GHN · Kho miền Nam · Thực tế · Mục 2'
  );
});

test('keeps matching available by code when statement listing is forbidden and explains a blocked import', async ({
  page,
}) => {
  allow(page, 403, 409);
  await page.route('**/api/v1/bank-statements/imports?*', (route) =>
    route.fulfill(failure(403, 'FORBIDDEN'))
  );
  await serve(page, () => failure(409, 'IMPORT_NOT_STAGED'), { match: API_MATCH });
  await page.getByRole('textbox', { name: 'Sao kê cần ghép' }).fill(IMPORT_ID);
  await page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' }).click();
  await expect(page.getByRole('alert')).toContainText('Sao kê đang bị chặn');
  await expect(page.getByText(/IMPORT_NOT_STAGED|BLOCKED|UUID/)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('an empty statement list offers import and keeps batch lookup available', async ({ page }) => {
  await page.route('**/api/v1/bank-statements/imports?*', (route) =>
    route.fulfill({
      json: { data: { items: [], next_cursor: null }, meta: { correlation_id: CID } },
    })
  );
  const requests = await serve(page, () => failure(404, 'RESOURCE_NOT_FOUND'), {
    match: API_MATCH,
  });
  await expect(page.getByRole('heading', { name: 'Chưa có sao kê để ghép' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Nhập sao kê ngân hàng' })).toHaveAttribute(
    'href',
    '/reconciliation/bank-statements'
  );
  await expect(page.getByRole('button', { name: 'Chạy ghép tham chiếu chính xác' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Theo đợt đối soát' }).click();
  await expect(page.getByLabel('Mã đợt đối soát')).toBeVisible();
  expect(requests).toEqual([]);
});
