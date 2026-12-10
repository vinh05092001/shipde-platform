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

  await page.getByLabel(/Mã bảng kê HVC/).fill(STATEMENT_ID);
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  await expect(page.getByText('Đã ghi nhận 10 sự kiện tính phí mới')).toBeVisible();
  expect(sawBodyOrCt).toBe(false);
  const result = page.getByRole('status', { name: 'Đã ghi nhận 10 sự kiện tính phí mới' });
  await expect(result.getByText(STATEMENT_ID, { exact: true })).toHaveCount(0);
  const reference = result.getByText(CID, { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await result.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);

  // Idempotent repeat
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  const replay = page.getByRole('status', {
    name: 'Lệnh chạy lặp lại an toàn — không phát sinh sự kiện tính phí mới',
  });
  await expect(replay).toBeVisible();
  const recorded = replay.getByRole('group', { name: 'Mới ghi nhận lần này: 0' });
  await expect(recorded.getByText('0', { exact: true })).toBeVisible();
  await expect(replay.getByText('recorded: 0', { exact: false })).toHaveCount(0);
  expect(calls).toBe(2);
  expect(sawBodyOrCt).toBe(false);
});

test('shows a safe 409 draft conflict without echoing server text or enum names', async ({
  page,
}) => {
  allow(page, 409);
  await serve(page, () => failure(409, 'CONFLICT'), { match: API_MATCH });

  await page.getByLabel(/Mã bảng kê HVC/).fill(STATEMENT_ID);
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  await expect(page.getByText(/Bảng kê vẫn là bản nháp/)).toBeVisible();
  await expect(page.getByText(/\b(?:DRAFT|RECONCILED|CLOSED)\b/)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('shows the 403 state with the support reference collapsed', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await page.getByLabel('Mã bảng kê HVC').fill(STATEMENT_ID);
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  const denied = page.getByTestId('state-forbidden');
  await expect(denied).toBeVisible();
  await expect(denied.getByRole('link', { name: 'Bảng kê hãng vận chuyển' })).toHaveAttribute(
    'href',
    '/reconciliation/carrier-statements'
  );
  await expect(denied.getByText('reconciliation:run_review_audit', { exact: false })).toHaveCount(
    0
  );
  const reference = denied.getByText('corr-403', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await denied.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel(/Mã bảng kê HVC/).fill(STATEMENT_ID);
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toBeVisible();
  const reference = signedOut.getByText('corr-401', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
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

  const field = page.getByLabel(/Mã bảng kê HVC/);
  await page.getByRole('button', { name: 'Ghi nhận sự kiện tính phí' }).click();
  await expect(page.locator('#billable-statement-id-error')).toHaveText(
    'Vui lòng nhập mã bảng kê HVC.'
  );
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAttribute(
    'aria-describedby',
    'billable-statement-id-help billable-statement-id-error'
  );
  await expect(field).toBeFocused();
  expect(calls).toBe(0);

  await field.fill(STATEMENT_ID);
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
});
