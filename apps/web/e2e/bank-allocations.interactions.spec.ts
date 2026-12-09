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

  await page.getByLabel('Mã dòng sao kê ngân hàng (Bank Line UUID)').fill(LINE_ID);
  await page.getByLabel('Mã tài khoản hãng vận chuyển (UUID)').fill(ACCOUNT_ID);
  await page.getByLabel('Mã đợt đối soát (batch_ref)').fill('BATCH-2026-12');
  await page.getByLabel('Số tiền phân bổ (VND nguyên)').fill('600000');
  await page.getByRole('button', { name: 'Xác nhận phân bổ' }).click();
  await expect(page.getByText(/Đã xác nhận phân bổ/)).toBeVisible();

  await page.getByLabel('Mã dòng sao kê cần xem (UUID)').fill(LINE_ID);
  await page.getByRole('button', { name: 'Xem phân bổ' }).click();
  await expect(page.getByText(/Đợt BATCH-2026-12/)).toBeVisible();

  await page.getByRole('button', { name: 'Hoàn tác phân bổ' }).click();
  await page.getByLabel('Ghi chú hoàn tác (bắt buộc)').fill('Điều chỉnh số tiền');
  await page.getByRole('button', { name: 'Xác nhận hoàn tác' }).click();
  await expect(page.getByText(/Đã hoàn tác phân bổ/)).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows safe 409 LINE_OVER_ALLOCATED warning without echoing server text', async ({ page }) => {
  allow(page, 409);
  await serve(page, () => failure(409, 'LINE_OVER_ALLOCATED'), { match: API_MATCH });

  await page.getByLabel('Mã dòng sao kê ngân hàng (Bank Line UUID)').fill(LINE_ID);
  await page.getByLabel('Mã tài khoản hãng vận chuyển (UUID)').fill(ACCOUNT_ID);
  await page.getByLabel('Mã đợt đối soát (batch_ref)').fill('BATCH-2026-12');
  await page.getByLabel('Số tiền phân bổ (VND nguyên)').fill('900000');
  await page.getByRole('button', { name: 'Xác nhận phân bổ' }).click();

  await expect(page.getByText(/vượt quá số dư còn lại của giao dịch ngân hàng/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel('Mã dòng sao kê cần xem (UUID)').fill(LINE_ID);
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

  const line = page.getByLabel('Mã dòng sao kê ngân hàng (Bank Line UUID)');
  await page.getByRole('button', { name: 'Xác nhận phân bổ' }).click();
  await expect(line).toHaveAttribute('aria-invalid', 'true');
  await expect(line).toHaveAttribute('aria-describedby', 'bank-alloc-form-error');
  await expect(line).toBeFocused();

  await line.fill(LINE_ID);
  await expect(line).not.toHaveAttribute('aria-invalid', 'true');
  const account = page.getByLabel('Mã tài khoản hãng vận chuyển (UUID)');
  await page.getByRole('button', { name: 'Xác nhận phân bổ' }).click();
  await expect(account).toHaveAttribute('aria-invalid', 'true');
  await expect(account).toBeFocused();

  const queryLine = page.getByLabel('Mã dòng sao kê cần xem (UUID)');
  await page.getByRole('button', { name: 'Xem phân bổ' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Mã dòng sao kê ngân hàng phải là UUID hợp lệ.' })
  ).toBeVisible();
  await expect(queryLine).toHaveAttribute('aria-invalid', 'true');
  await expect(queryLine).toHaveAttribute('aria-describedby', 'bank-alloc-query-error');
  await expect(queryLine).toBeFocused();
  expect(apiCalls).toBe(0);
});
