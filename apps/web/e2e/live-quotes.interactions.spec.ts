import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/shipping-options/quotes/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/shipping-options/quotes');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
    )
  );
};`;

registerLedgerHarness(APP);

const ACCT_1 = '11111111-1111-4111-8111-111111111111';
const ACCT_2 = '22222222-2222-4222-8222-222222222222';
const API_MATCH = /\/api\/v1\/shipping-options\/live-quotes$/;

test('keeps AVAILABLE carrier usable alongside UNKNOWN_ERROR TIMEOUT, retries timed-out account alone, and passes axe', async ({
  page,
}) => {
  let callCount = 0;

  await serve(
    page,
    (_url, route) => {
      callCount += 1;
      const body = route.request().postDataJSON() as { account_ids?: string[] };
      if (callCount === 1) {
        return {
          status: 200,
          json: {
            data: {
              results: [
                {
                  carrier_account_id: ACCT_1,
                  carrier_code: 'GHN',
                  availability: 'AVAILABLE',
                  reason_code: null,
                  latency_ms: 145,
                  options: [
                    {
                      service_code: 'STANDARD',
                      total_fee_vnd: 28000,
                      expires_at: '2026-12-06T03:00:00.000Z',
                      sla_days: { min_days: 2, max_days: 3 },
                    },
                  ],
                },
                {
                  carrier_account_id: ACCT_2,
                  carrier_code: 'GHTK',
                  availability: 'UNKNOWN_ERROR',
                  reason_code: 'TIMEOUT',
                  latency_ms: 6000,
                  options: [],
                },
              ],
              truncated: false,
            },
            meta: { correlation_id: 'corr-lq-1' },
          },
        };
      }
      expect(body.account_ids).toEqual([ACCT_2]);
      return {
        status: 200,
        json: {
          data: {
            results: [
              {
                carrier_account_id: ACCT_2,
                carrier_code: 'GHTK',
                availability: 'AVAILABLE',
                reason_code: null,
                latency_ms: 220,
                options: [
                  {
                    service_code: 'FAST',
                    total_fee_vnd: 31000,
                    expires_at: null,
                    sla_days: { min_days: 1, max_days: 2 },
                  },
                ],
              },
            ],
            truncated: false,
          },
          meta: { correlation_id: 'corr-lq-2' },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();
  await expect(page.getByText('Có giá đặt đơn')).toBeVisible();
  await expect(page.getByText(/28\.000\s*[₫đ]/).first()).toBeVisible();
  await expect(page.getByText('Chưa xác định (lỗi/quá thời gian)')).toBeVisible();
  await expect(page.getByText('TIMEOUT')).toBeVisible();

  await page.getByRole('button', { name: 'Thử hỏi lại tài khoản này' }).click();
  await expect(page.getByText(/31\.000\s*[₫đ]/).first()).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows safe 503 QUOTE_BUDGET_EXHAUSTED banner without echoing server text', async ({
  page,
}) => {
  allow(page, 503);
  await serve(page, () => failure(503, 'QUOTE_BUDGET_EXHAUSTED'), { match: API_MATCH });

  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();
  await expect(page.getByText(/Hết ngân sách thời gian 8 giây/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByRole('button', { name: 'Hỏi báo giá song song' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});
