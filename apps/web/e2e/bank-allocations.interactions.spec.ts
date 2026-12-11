import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/reconciliation/bank-allocations/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/bank-allocations');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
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
});

const LINE_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const IMPORT_ID = '33333333-3333-4333-8333-333333333333';
const LINK_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const API_MATCH = /\/api\/v1\/bank-allocations/;

test('creates allocation, queries line links, reverses link with reason, and passes axe', async ({
  page,
}) => {
  let active = true;

  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      if (method === 'POST' && url.pathname === '/api/v1/bank-allocations') {
        expect(route.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
        expect(route.request().postDataJSON()).toEqual({
          bank_line_id: LINE_ID,
          carrier_account_id: ACCOUNT_ID,
          batch_ref: 'BATCH-2026-12',
          amount_vnd: 600000,
        });
        active = true;
        return {
          status: 201,
          json: {
            data: {
              id: LINK_ID,
              bank_line_id: LINE_ID,
              transaction_id: 'TX-001',
              carrier_account_id: ACCOUNT_ID,
              batch_ref: 'BATCH-2026-12',
              carrier_statement_import_id: IMPORT_ID,
              amount_vnd: 600000,
              allocated_by: ACTOR_ID,
              created_at: '2026-12-05T10:00:00.000Z',
              line_amount_vnd: 1000000,
              line_allocated_vnd: 600000,
              line_remaining_vnd: 400000,
              batch_net_vnd: 600000,
              batch_allocated_vnd: 600000,
              batch_remaining_vnd: 0,
            },
            meta: { correlation_id: 'corr-alloc-1' },
          },
        };
      }
      if (method === 'GET' && url.pathname === '/api/v1/bank-allocations') {
        return {
          status: 200,
          json: {
            data: {
              items: active
                ? [
                    {
                      id: LINK_ID,
                      bank_line_id: LINE_ID,
                      carrier_account_id: ACCOUNT_ID,
                      batch_ref: 'BATCH-2026-12',
                      carrier_statement_import_id: IMPORT_ID,
                      amount_vnd: 600000,
                      allocated_by: ACTOR_ID,
                      created_at: '2026-12-05T10:00:00.000Z',
                    },
                  ]
                : [],
              has_more: false,
              line: {
                bank_line_id: LINE_ID,
                transaction_id: 'TX-001',
                amount_vnd: 1000000,
                allocated_vnd: active ? 600000 : 0,
                remaining_vnd: active ? 400000 : 1000000,
              },
              batch: null,
            },
            meta: { correlation_id: 'corr-list-1' },
          },
        };
      }
      if (method === 'POST' && url.pathname === `/api/v1/bank-allocations/${LINK_ID}/reverse`) {
        expect(route.request().postDataJSON()).toEqual({
          reason_code: 'WRONG_AMOUNT',
          note: 'Điều chỉnh số tiền',
        });
        active = false;
        return {
          status: 200,
          json: {
            data: {
              allocation_id: LINK_ID,
              bank_line_id: LINE_ID,
              carrier_account_id: ACCOUNT_ID,
              batch_ref: 'BATCH-2026-12',
              carrier_statement_import_id: IMPORT_ID,
              amount_vnd: 600000,
              allocated_by: ACTOR_ID,
              allocated_at: '2026-12-05T10:00:00.000Z',
              reversed_by: ACTOR_ID,
              reversed_at: '2026-12-05T10:10:00.000Z',
              reason_code: 'WRONG_AMOUNT',
              note: 'Điều chỉnh số tiền',
            },
            meta: { correlation_id: 'corr-rev-1' },
          },
        };
      }
      return failure(404, 'NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã dòng sao kê ngân hàng').fill(LINE_ID);
  await page.getByLabel('Mã tài khoản hãng vận chuyển').fill(ACCOUNT_ID);
  await page.getByLabel('Mã đợt đối soát', { exact: true }).fill('BATCH-2026-12');
  await page.getByLabel('Số tiền phân bổ (đồng)').fill('600000');
  await page.getByRole('button', { name: 'Xác nhận phân bổ' }).click();
  await expect(page.getByText(/Đã xác nhận phân bổ/)).toBeVisible();

  await page.getByLabel('Mã dòng sao kê cần xem').fill(LINE_ID);
  await page.getByRole('button', { name: 'Xem phân bổ' }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  const results = page.getByRole('table', { name: 'Các khoản phân bổ đã xác nhận' });
  await expect(results.getByText('BATCH-2026-12')).toBeVisible();
  await expect(results.getByText('17:00 05/12/2026')).toBeVisible();
  await expect(results.getByText('Đã xác nhận', { exact: true })).toBeVisible();
  await expect(results.locator('tbody tr')).toHaveCSS('display', 'table-row');
  await expect(results).not.toContainText(LINE_ID);
  await expect(results).not.toContainText(LINK_ID);
  await expect(page.getByText('corr-list-1')).toBeHidden();
  await expect(page.getByText('400.000 đ', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Hoàn tác phân bổ' }).click();
  await page.getByLabel('Ghi chú hoàn tác (bắt buộc)').fill('Điều chỉnh số tiền');
  await page.getByRole('button', { name: 'Xác nhận hoàn tác' }).click();
  await expect(page.getByText(/Đã hoàn tác phân bổ/)).toBeVisible();

  await expect(page.getByRole('heading', { name: 'Chưa có khoản phân bổ' })).toBeVisible();
  await expect(page.getByText('1.000.000 đ', { exact: true })).toHaveCount(2);
  await expect(page.locator('main.console-page')).not.toContainText('WRONG_AMOUNT');

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows safe 409 LINE_OVER_ALLOCATED warning without echoing server text', async ({ page }) => {
  allow(page, 409);
  await serve(page, () => failure(409, 'LINE_OVER_ALLOCATED'), { match: API_MATCH });

  await page.getByLabel('Mã dòng sao kê ngân hàng').fill(LINE_ID);
  await page.getByLabel('Mã tài khoản hãng vận chuyển').fill(ACCOUNT_ID);
  await page.getByLabel('Mã đợt đối soát', { exact: true }).fill('BATCH-2026-12');
  await page.getByLabel('Số tiền phân bổ (đồng)').fill('900000');
  await page.getByRole('button', { name: 'Xác nhận phân bổ' }).click();

  await expect(page.getByText(/vượt quá số dư còn lại của giao dịch ngân hàng/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel('Mã dòng sao kê cần xem').fill(LINE_ID);
  await page.getByRole('button', { name: 'Xem phân bổ' }).click();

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

  const line = page.getByLabel('Mã dòng sao kê ngân hàng');
  await page.getByRole('button', { name: 'Xác nhận phân bổ' }).click();
  await expect(line).toHaveAttribute('aria-invalid', 'true');
  await expect(line).toHaveAttribute('aria-describedby', 'bank-alloc-form-error');
  await expect(line).toBeFocused();

  await line.fill(LINE_ID);
  await expect(line).not.toHaveAttribute('aria-invalid', 'true');
  const account = page.getByLabel('Mã tài khoản hãng vận chuyển');
  await page.getByRole('button', { name: 'Xác nhận phân bổ' }).click();
  await expect(account).toHaveAttribute('aria-invalid', 'true');
  await expect(account).toBeFocused();

  const queryLine = page.getByLabel('Mã dòng sao kê cần xem');
  await page.getByRole('button', { name: 'Xem phân bổ' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Hãy nhập đúng mã dòng từ sao kê ngân hàng.' })
  ).toBeVisible();
  await expect(queryLine).toHaveAttribute('aria-invalid', 'true');
  await expect(queryLine).toHaveAttribute('aria-describedby', 'bank-alloc-query-error');
  await expect(queryLine).toBeFocused();
  expect(apiCalls).toBe(0);
});

test('batch lookup on mobile shows a negative balance and clears the applied filter', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seen = await serve(
    page,
    () => ({
      json: {
        data: {
          line: null,
          batch: {
            carrier_account_id: ACCOUNT_ID,
            batch_ref: 'DOT-12',
            carrier_statement_import_id: IMPORT_ID,
            net_vnd: 50000,
            allocated_vnd: 60000,
            remaining_vnd: -10000,
            over_allocated: true,
          },
          items: [
            {
              id: LINK_ID,
              bank_line_id: LINE_ID,
              carrier_account_id: ACCOUNT_ID,
              batch_ref: 'DOT-12',
              carrier_statement_import_id: IMPORT_ID,
              amount_vnd: 60000,
              allocated_by: ACTOR_ID,
              created_at: '2026-12-05T10:00:00.000Z',
            },
          ],
          has_more: false,
        },
        meta: { correlation_id: 'corr-batch' },
      },
    }),
    { match: API_MATCH }
  );
  await page.getByLabel('Tra cứu theo').selectOption('batch');
  await page.getByLabel('Mã tài khoản hãng cần xem').fill(ACCOUNT_ID);
  const batch = page.getByLabel('Mã đợt đối soát cần xem');
  await batch.fill('DOT-12');
  await batch.press('Enter');
  await expect(
    page.getByRole('alert').filter({ hasText: 'Đã phân bổ vượt giá trị ròng' })
  ).toBeVisible();
  await expect(page.getByText('-10.000 đ', { exact: true })).toBeVisible();
  expect(Object.fromEntries(seen[0].searchParams)).toEqual({
    carrier_account_id: ACCOUNT_ID,
    batch_ref: 'DOT-12',
  });
  await expect(page.locator('main table tbody tr')).toHaveCSS('display', 'grid');
  expect(
    await page.locator('main.console-page').evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  await page.getByRole('button', { name: 'Hoàn tác phân bổ', exact: true }).click();
  await expect(page.getByLabel('Lý do hoàn tác')).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole('button', { name: 'Xóa lọc' }).click();
  await expect(batch).toHaveValue('');
  await expect(page.getByRole('table', { name: 'Các khoản phân bổ đã xác nhận' })).toHaveCount(0);
});

test('lookup failure can be retried and keeps the support reference behind a disclosure', async ({
  page,
}) => {
  allow(page, 503, 403);
  let attempts = 0;
  await serve(
    page,
    () => (++attempts === 1 ? failure(503, 'UNAVAILABLE') : failure(403, 'FORBIDDEN')),
    { match: API_MATCH }
  );
  await page.getByLabel('Mã dòng sao kê cần xem').fill(LINE_ID);
  await page.getByRole('button', { name: 'Xem phân bổ' }).click();
  const error = page.getByTestId('state-error');
  await expect(error.getByText('corr-503')).toBeHidden();
  await error.getByText('Chi tiết kỹ thuật').click();
  await expect(error.getByText('corr-503')).toBeVisible();
  await error.getByRole('button', { name: 'Thử lại' }).click();
  const forbidden = page.getByTestId('state-forbidden');
  await expect(
    forbidden.getByRole('heading', { name: 'Bạn chưa có quyền xem phân bổ' })
  ).toBeVisible();
  await expect(forbidden.getByRole('link', { name: 'Về đợt đối soát' })).toHaveAttribute(
    'href',
    '/reconciliation/settlement-batches'
  );
  await expect(forbidden.getByText('corr-403')).toBeHidden();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('an uncertain allocation keeps its key on retry; changing the command uses a fresh key', async ({
  page,
}) => {
  allow(page, 503);
  const keys: string[] = [];
  const references: string[] = [];
  await serve(
    page,
    (_url, route) => {
      keys.push(route.request().headers()['idempotency-key']);
      references.push(route.request().headers()['x-correlation-id']);
      return failure(503, 'UNAVAILABLE');
    },
    { match: API_MATCH }
  );
  await page.getByLabel('Mã dòng sao kê ngân hàng').fill(LINE_ID);
  await page.getByLabel('Mã tài khoản hãng vận chuyển').fill(ACCOUNT_ID);
  await page.getByLabel('Mã đợt đối soát', { exact: true }).fill('BATCH-2026-12');
  const amount = page.getByLabel('Số tiền phân bổ (đồng)');
  await amount.fill('600000');
  const submit = page.getByRole('button', { name: 'Xác nhận phân bổ' });
  for (const [index, value] of ['600000', '600000', '700000'].entries()) {
    await amount.fill(value);
    await submit.click();
    await expect.poll(() => keys.length).toBe(index + 1);
    await expect(page.getByText(/tạm thời không phản hồi/)).toBeVisible();
  }
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).toMatch(/^[0-9a-f-]{36}$/);
  expect(keys[2]).not.toBe(keys[0]);
  expect(new Set(references).size).toBe(3);
});
