import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { ExceptionRedelivery } from '@shipde/contracts';
import { allow, failure, ORIGIN, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';
import { detail, item } from './exception-workbox-fixtures';

const REQ_ID = '11111111-2222-4333-8444-555555555555';
const CASE_ID = '22222222-3333-4444-8555-666666666666';

const options = {
  list: `/api/v1/exceptions/${CASE_ID}/redelivery*`,
  at: `/exceptions/${CASE_ID}/redelivery`,
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { ExceptionRedeliveryScreen } from './src/features/exception-redelivery/ExceptionRedeliveryScreen';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ExceptionRedeliveryScreen caseId="${CASE_ID}" initialVersion={1} /></AppShell></AuthProvider>);
  };
`);

const caseUrl = `${ORIGIN}/api/v1/exceptions/${CASE_ID}`;
const readOptions = { ...options, match: /\/api\/v1\/exceptions(?:[/?]|$)/ };

test.beforeEach(async ({ page }) => {
  await page.route(caseUrl, (route) => route.fulfill(detail(item(1, { id: CASE_ID }), 1)));
});

test('a 404 read shows the missing case and hides the redelivery form', async ({ page }) => {
  allow(page, 404);
  const seen = await serve(page, () => failure(404, 'RESOURCE_NOT_FOUND'), readOptions);
  await expect(page.getByTestId('state-record-not-found')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SECRET);
  expect(seen.map(String)).toEqual([caseUrl]);
});

test('retry after a failed read requests the same case once more', async ({ page }) => {
  allow(page, 503);
  let attempts = 0;
  const seen = await serve(
    page,
    () => (++attempts === 1 ? failure(503, 'UNAVAILABLE') : detail(item(1, { id: CASE_ID }), 2)),
    readOptions
  );
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);
  const submit = page.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' });
  await expect(submit).toHaveCount(0);
  expect(seen.map(String)).toEqual([caseUrl]);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(submit).toBeVisible();
  expect(seen.map(String)).toEqual([caseUrl, caseUrl]);
});

test('the form waits for a visible finished case and uses its observed version', async ({
  page,
}) => {
  let finishRead!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishRead = resolve;
  });
  const seen = await serve(
    page,
    async () => {
      await pending;
      return detail(item(1, { id: CASE_ID, status: 'RETURNED' }), 7);
    },
    readOptions
  );
  const submit = page.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' });
  await expect(page.getByText('Đang tải hồ sơ sự cố giao hàng')).toBeAttached();
  await expect(submit).toHaveCount(0);
  finishRead();
  await expect(submit).toBeVisible();
  await expect(page.getByLabel('Phiên bản ca ngoại lệ hiện thấy')).toHaveValue('7');
  expect(seen.map(String)).toEqual([caseUrl]);
});

function manualState(
  doneCodes: string[] = [],
  status: 'CHECKLIST_OPEN' | 'CHECKLIST_DONE' = 'CHECKLIST_OPEN',
  carrierReference: string | null = null
): ExceptionRedelivery {
  return {
    id: REQ_ID,
    case_id: CASE_ID,
    path: 'MANUAL_CHECKLIST',
    status,
    capability_outcome: 'PARTNER_CONFIRMATION_REQUIRED',
    version: 1 + doneCodes.length + (status === 'CHECKLIST_DONE' ? 1 : 0),
    checklist: [
      {
        code: 'CONTACT_CARRIER',
        label: 'Liên hệ tổng đài hãng',
        done: doneCodes.includes('CONTACT_CARRIER'),
      },
      {
        code: 'CONFIRM_RECIPIENT',
        label: 'Xác nhận người nhận',
        done: doneCodes.includes('CONFIRM_RECIPIENT'),
      },
      {
        code: 'RECORD_CARRIER_REFERENCE',
        label: 'Ghi mã phiếu hãng',
        done: doneCodes.includes('RECORD_CARRIER_REFERENCE'),
      },
      {
        code: 'MONITOR_NEXT_ATTEMPT',
        label: 'Theo dõi lượt phát tiếp theo',
        done: doneCodes.includes('MONITOR_NEXT_ATTEMPT'),
      },
    ],
    carrier_reference: carrierReference,
    closed_at: status === 'CHECKLIST_DONE' ? '2026-12-05T10:20:00.000Z' : null,
    case_status: status === 'CHECKLIST_DONE' ? 'REATTEMPT_REQUESTED' : 'OPEN',
    case_version: status === 'CHECKLIST_DONE' ? 2 : 1,
    created_at: '2026-12-05T10:00:00.000Z',
    replayed: false,
  };
}

test('confirms redelivery, walks through manual checklist with reference, closes and passes a11y', async ({
  page,
}) => {
  const done: string[] = [];
  let ref: string | null = null;
  let closed = false;

  await serve(
    page,
    (url, route) => {
      if (url.pathname.endsWith('/checklist')) {
        const body = route.request().postDataJSON() as {
          step: string;
          carrier_reference?: string;
        };
        if (!done.includes(body.step)) done.push(body.step);
        if (body.carrier_reference) ref = body.carrier_reference;
        return {
          status: 200,
          json: {
            data: manualState(done, 'CHECKLIST_OPEN', ref),
            meta: { correlation_id: 'tick-ok' },
          },
        };
      }
      if (url.pathname.endsWith('/close')) {
        closed = true;
        return {
          status: 200,
          json: {
            data: manualState(done, 'CHECKLIST_DONE', ref),
            meta: { correlation_id: 'close-ok' },
          },
        };
      }
      expect(route.request().headers()['idempotency-key']?.length).toBeGreaterThanOrEqual(16);
      return {
        status: 201,
        json: {
          data: manualState(done, closed ? 'CHECKLIST_DONE' : 'CHECKLIST_OPEN', ref),
          meta: { correlation_id: 'req-ok' },
        },
      };
    },
    options
  );

  const submit = page.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' });
  await expect(submit).toBeDisabled();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel(/Tôi xác nhận muốn yêu cầu giao lại/).check();
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect(page.getByTestId('redelivery-manual-checklist')).toBeVisible();
  await page.getByTestId('checklist-step-CONTACT_CARRIER').getByRole('button').click();
  await page.getByTestId('checklist-step-CONFIRM_RECIPIENT').getByRole('button').click();
  await page.getByLabel(/Mã phiếu/).fill('CS-9001');
  await page.getByTestId('checklist-step-RECORD_CARRIER_REFERENCE').getByRole('button').click();
  await page.getByTestId('checklist-step-MONITOR_NEXT_ATTEMPT').getByRole('button').click();

  await page.getByLabel(/Xác nhận đã hoàn tất cả 4 bước/).check();
  await page.getByRole('button', { name: 'Đóng danh sách kiểm tra' }).click();
  await expect(page.getByTestId('checklist-status-badge')).toHaveText('Đã hoàn tất & đóng');
});

test('shows localized carrier-command status and keeps the case reference optional at 390px', async ({
  page,
}) => {
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  const { css } = await postcss([tailwind({ base: process.cwd() })]).process(source, { from });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addStyleTag({ content: css });
  await serve(
    page,
    (_url, route) => {
      expect(route.request().postDataJSON()).toEqual({ confirmed: true, version: 1 });
      return {
        status: 201,
        json: {
          data: {
            ...manualState(),
            path: 'CARRIER_COMMAND',
            status: 'PENDING_DISPATCH',
            checklist: [],
            capability_outcome: null,
            case_status: 'REATTEMPT_REQUESTED',
            case_version: 2,
          } satisfies ExceptionRedelivery,
          meta: { correlation_id: 'carrier-command-ref' },
        },
      };
    },
    options
  );

  const form = page.getByRole('form', { name: 'Xác nhận yêu cầu giao lại' });
  await expect(form.getByText(CASE_ID, { exact: true })).toBeHidden();
  await form.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(form.getByText(CASE_ID, { exact: true })).toBeVisible();
  await form.getByLabel(/Tôi xác nhận muốn yêu cầu giao lại/).check();
  await form.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' }).click();

  const command = page.getByTestId('redelivery-carrier-command');
  await expect(command.getByText('Chờ gửi hãng', { exact: true })).toBeVisible();
  await expect(command.getByText('Đã yêu cầu giao lại', { exact: true })).toBeVisible();
  await expect(command).not.toContainText(/PENDING_DISPATCH|REATTEMPT_REQUESTED/);
  await expect(page.getByText('carrier-command-ref', { exact: true })).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('handles 409 VERSION_CONFLICT by offering one-click sync to current_version', async ({
  page,
}) => {
  allow(page, 409);
  await serve(
    page,
    () => ({
      status: 409,
      json: {
        error: {
          code: 'VERSION_CONFLICT',
          message: SECRET,
          retryable: false,
          current_version: 5,
        },
        meta: { correlation_id: 'corr-409' },
      },
    }),
    options
  );

  await page.getByLabel(/Tôi xác nhận muốn yêu cầu giao lại/).check();
  await page.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' }).click();

  const warn = page.getByTestId('redelivery-feedback-warn');
  await expect(warn).toBeVisible();
  await expect(warn).not.toContainText(SECRET);
  await page.getByRole('button', { name: 'Cập nhật sang phiên bản 5' }).click();
  await expect(page.getByLabel('Phiên bản ca ngoại lệ hiện thấy')).toHaveValue('5');
});

test('401 on request ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await page.getByLabel(/Tôi xác nhận muốn yêu cầu giao lại/).check();
  await page.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeVisible();
});
