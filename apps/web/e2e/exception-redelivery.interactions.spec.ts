import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { ExceptionRedelivery } from '@shipde/contracts';
import { allow, failure, ORIGIN, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';
import { item, list } from './exception-workbox-fixtures';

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

const workbox = `${ORIGIN}/api/v1/exceptions?*`;
function unexpectedAction(): never {
  throw new Error('Unexpected redelivery request');
}

test.beforeEach(async ({ page }) => {
  await page.route(workbox, (route) => route.fulfill(list([item(1, { id: CASE_ID })])));
});

test('a 404 read shows the missing case and hides the redelivery form', async ({ page }) => {
  allow(page, 404);
  await page.route(workbox, (route) => route.fulfill(failure(404, 'RESOURCE_NOT_FOUND')));
  await serve(page, unexpectedAction, options);
  await expect(page.getByTestId('state-record-not-found')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('retry after a failed read opens the form for a visible case on page two', async ({
  page,
}) => {
  allow(page, 503);
  const pages: string[] = [];
  await page.route(workbox, (route) => {
    const query = new URL(route.request().url()).searchParams;
    pages.push(query.get('page')!);
    if (pages.length === 1) return route.fulfill(failure(503, 'UNAVAILABLE'));
    if (query.get('page') === '1') {
      return route.fulfill(list(Array.from({ length: 50 }, (_, i) => item(i))));
    }
    return route.fulfill(list([item(1, { id: CASE_ID })], 2));
  });
  await serve(page, unexpectedAction, options);
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);
  const submit = page.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' });
  await expect(submit).toHaveCount(0);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(submit).toBeVisible();
  expect(pages).toEqual(['1', '1', '2']);
});

test('the form waits for a visible finished case and uses its observed version', async ({
  page,
}) => {
  let finishRead!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishRead = resolve;
  });
  await page.route(workbox, async (route) => {
    if (new URL(route.request().url()).searchParams.get('status') !== 'RETURNED') {
      return route.fulfill(list([]));
    }
    await pending;
    const { json } = list([item(1, { id: CASE_ID, status: 'RETURNED' })]);
    return route.fulfill({
      json: { ...json, meta: { ...json.meta, case_versions: { [CASE_ID]: 7 } } },
    });
  });
  await serve(page, unexpectedAction, options);
  const submit = page.getByRole('button', { name: 'Xác nhận yêu cầu giao lại' });
  await expect(page.getByText('Đang tải hồ sơ sự cố giao hàng')).toBeAttached();
  await expect(submit).toHaveCount(0);
  finishRead();
  await expect(submit).toBeVisible();
  await expect(page.getByLabel('Phiên bản ca ngoại lệ hiện thấy')).toHaveValue('7');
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
  await expect(page.getByText('corr-401')).toBeVisible();
});
