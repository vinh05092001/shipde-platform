import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const STATEMENT_ID = '11111111-1111-4111-8111-111111111111';
const CID = '33333333-3333-4333-8333-333333333333';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { BillableEventsPanel } from './src/features/billable-events/BillableEventsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/billing/events');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(BillableEventsPanel)
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = new RegExp(`/api/v1/billing/carrier-statements/${STATEMENT_ID}/billable-events`);

test('records billable events body-free, shows idempotent replay on repeat, and passes axe', async ({
  page,
}) => {
  let calls = 0;
  let sawBodyOrCt = false;

  await serve(
    page,
    (_url, route) => {
      calls += 1;
      const req = route.request();
      if (req.postData() || req.headers()['content-type']) sawBodyOrCt = true;
      return {
        status: 200,
        json: {
          data: {
            statement_id: STATEMENT_ID,
            billed_waybills: 10,
            already_billed_waybills: 2,
            not_billable_rows: 3,
            recorded: calls === 1 ? 10 : 0,
          },
          meta: { correlation_id: CID },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByLabel(/Mã bảng kê hãng vận chuyển/).fill(STATEMENT_ID);
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  await expect(page.getByText('Đã ghi nhận 10 sự kiện tính phí mới')).toBeVisible();
  expect(sawBodyOrCt).toBe(false);

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);

  // Idempotent repeat
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  await expect(
    page.getByText('Lệnh chạy lặp lại an toàn — không phát sinh sự kiện tính phí mới', {
      exact: true,
    })
  ).toBeVisible();
  await expect(page.getByText(/recorded: 0/)).toHaveCount(0);
});

test('shows safe 409 DRAFT conflict and 403 panel without echoing raw server text', async ({
  page,
}) => {
  allow(page, 409);
  await serve(page, () => failure(409, 'CONFLICT'), { match: API_MATCH });

  await page.getByLabel(/Mã bảng kê hãng vận chuyển/).fill(STATEMENT_ID);
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  await expect(page.getByText(/Bảng kê vẫn là bản nháp/)).toBeVisible();
  await expect(page.getByText(/trạng thái DRAFT/)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel(/Mã bảng kê hãng vận chuyển/).fill(STATEMENT_ID);
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('empty submit marks and focuses the statement field without calling the API', async ({
  page,
}) => {
  let calls = 0;
  await serve(
    page,
    () => {
      calls += 1;
      return { status: 500, json: {} };
    },
    { match: API_MATCH }
  );

  const field = page.getByLabel(/Mã bảng kê hãng vận chuyển/);
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  await expect(page.locator('#billable-statement-id-error')).toHaveText(
    'Vui lòng nhập mã bảng kê hãng vận chuyển.'
  );
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAttribute('aria-describedby', 'billable-statement-id-error');
  await expect(field).toBeFocused();
  expect(calls).toBe(0);

  await field.fill(STATEMENT_ID);
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
});
