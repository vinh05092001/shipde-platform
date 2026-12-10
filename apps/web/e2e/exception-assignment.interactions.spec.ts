import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { exceptionAssignmentPath } from '../src/features/exception-assignment/exception-assignment-api';
import { allow, failure, ORIGIN, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';
import { detail, item } from './exception-workbox-fixtures';

const CASE_ID = '11111111-1111-4111-8111-111111111111';
const USER_A = '22222222-2222-4222-8222-222222222222';

const options = {
  list: exceptionAssignmentPath(CASE_ID),
  at: `/exceptions/${CASE_ID}/assignment`,
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { ExceptionAssignmentScreen } from './src/features/exception-assignment/ExceptionAssignmentScreen';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ExceptionAssignmentScreen caseId="${CASE_ID}" /></AppShell></AuthProvider>);
  };
`);

const caseUrl = `${ORIGIN}/api/v1/exceptions/${CASE_ID}`;
const readOptions = { ...options, match: /\/api\/v1\/exceptions(?:[/?]|$)/ };

test.beforeEach(async ({ page }) => {
  await page.route(caseUrl, (route) => route.fulfill(detail(item(1, { id: CASE_ID }), 2)));
});

for (const [status, code] of [
  [400, 'VALIDATION_ERROR'],
  [404, 'RESOURCE_NOT_FOUND'],
] as const) {
  test(`a ${status} read shows the missing case and hides the assignment form`, async ({
    page,
  }) => {
    allow(page, status);
    const seen = await serve(page, () => failure(status, code), readOptions);
    const missing = page.getByTestId('state-record-not-found');
    await expect(missing).toBeVisible();
    await expect(missing.getByRole('link')).toHaveAttribute('href', '/exceptions');
    await expect(page.getByRole('button', { name: 'Xác nhận phân công' })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(SECRET);
    expect(seen.map(String)).toEqual([caseUrl]);
  });
}

test('a forbidden read hides the assignment form', async ({ page }) => {
  allow(page, 403);
  const seen = await serve(page, () => failure(403, 'FORBIDDEN'), readOptions);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận phân công' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SECRET);
  expect(seen.map(String)).toEqual([caseUrl]);
});

test('390px: read error keeps the technical reference collapsed and retries', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  allow(page, 503);
  let reads = 0;
  const seen = await serve(
    page,
    () => {
      reads += 1;
      return reads === 1 ? failure(503, 'UNAVAILABLE') : detail(item(1, { id: CASE_ID }), 2);
    },
    readOptions
  );
  const error = page.getByTestId('state-error');
  await expect(error.getByRole('alert').getByRole('heading')).toHaveText(
    'Chưa tải được hồ sơ sự cố giao hàng'
  );
  await expect(error.getByRole('alert')).toContainText(
    'Dữ liệu chưa thay đổi. Hãy thử tải lại hồ sơ.'
  );
  const supportCode = error.getByText('corr-503', { exact: true });
  await expect(supportCode).toBeHidden();
  await error.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(supportCode).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận phân công' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SECRET);
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByRole('form', { name: 'Phân công người xử lý' })).toBeVisible();
  await expect(page.getByLabel('Phiên bản hồ sơ hiện tại *', { exact: true })).toHaveValue('2');
  expect(seen.map(String)).toEqual([caseUrl, caseUrl]);
});

test('401 on the case read opens login recovery with the support code', async ({ page }) => {
  allow(page, 401);
  const seen = await serve(page, () => failure(401, 'SESSION_INVALID'), readOptions);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  const recovery = page.getByTestId('signed-out');
  const supportCode = recovery.getByText('corr-401', { exact: true });
  await expect(supportCode).toBeHidden();
  await recovery.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(supportCode).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận phân công' })).toHaveCount(0);
  expect(seen.map(String)).toEqual([caseUrl]);
});

test('assigns exception case, recovers from 409 VERSION_CONFLICT using current_version, and passes a11y', async ({
  page,
}) => {
  const bodies: { assignee_user_id: string; version: number }[] = [];

  const seen = await serve(
    page,
    (url, route) => {
      if (route.request().method() === 'GET' && url.href === caseUrl) {
        return detail(item(1, { id: CASE_ID }), 2);
      }
      if (
        route.request().method() === 'POST' &&
        url.pathname === exceptionAssignmentPath(CASE_ID)
      ) {
        const body = route.request().postDataJSON() as {
          assignee_user_id: string;
          version: number;
        };
        bodies.push(body);
        if (body.version === 2) {
          return {
            status: 409,
            json: {
              error: {
                code: 'VERSION_CONFLICT',
                message: SECRET,
                retryable: false,
                current_version: 3,
              },
              meta: { correlation_id: 'corr-exc03-409' },
            },
          };
        }
        return {
          status: 200,
          json: {
            data: {
              id: CASE_ID,
              status: 'ASSIGNED',
              assigned_to: body.assignee_user_id,
              version: body.version + 1,
              updated_at: '2026-12-06T01:30:00.000Z',
            },
            meta: { correlation_id: 'corr-exc03-ok' },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    readOptions
  );

  allow(page, 409);

  await expect(
    page.getByRole('heading', { name: 'Phân công xử lý sự cố giao hàng' })
  ).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(page.getByText(CASE_ID, { exact: true })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel('Mã nhân sự phụ trách *', { exact: true }).fill(USER_A);
  expect(seen.map(String)).toEqual([caseUrl]);
  await page.getByRole('button', { name: 'Xác nhận phân công' }).click();

  const warn = page.getByTestId('exception-assign-feedback-warn');
  await expect(warn).toContainText('v3');
  const supportCode = warn.getByText('corr-exc03-409', { exact: true });
  await expect(supportCode).toBeHidden();
  await warn.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(supportCode).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);

  await page.getByRole('button', { name: 'Áp dụng phiên bản v3' }).click();
  await page.getByRole('button', { name: 'Xác nhận phân công' }).click();

  await expect(page.getByTestId('exception-assign-feedback-success')).toContainText('v4');
  const assignment = page.getByTestId('exception-assign-summary');
  await expect(assignment.getByText('Đã phân công', { exact: true })).toHaveAttribute(
    'data-tone',
    'info'
  );
  await expect(assignment).toContainText('Đã có người phụ trách');
  await expect(assignment).not.toContainText('ASSIGNED');
  const technicalAssignee = assignment.getByText(USER_A, { exact: true });
  await expect(technicalAssignee).toBeHidden();
  await assignment.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(technicalAssignee).toBeVisible();
  expect(bodies).toEqual([
    { assignee_user_id: USER_A, version: 2 },
    { assignee_user_id: USER_A, version: 3 },
  ]);
});

test('shows safe warning on 403 SCOPE_FORBIDDEN and 401 ends session cleanly', async ({ page }) => {
  allow(page, 403);
  await serve(
    page,
    () => ({
      status: 403,
      json: {
        error: { code: 'SCOPE_FORBIDDEN', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-exc03-403' },
      },
    }),
    options
  );

  await page.getByLabel('Mã nhân sự phụ trách *', { exact: true }).fill(USER_A);
  await page.getByRole('button', { name: 'Xác nhận phân công' }).click();
  const warn = page.getByTestId('exception-assign-feedback-warn');
  await expect(warn).toContainText('ngoài phạm vi chi nhánh/kho');
  await expect(page.locator('body')).not.toContainText(SECRET);
  await expect(
    warn.getByRole('heading', { name: 'Bạn không thể phân công hồ sơ này' })
  ).toBeVisible();
});

test('401 on assign ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);

  await page.getByLabel('Mã nhân sự phụ trách *', { exact: true }).fill(USER_A);
  await page.getByRole('button', { name: 'Xác nhận phân công' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  const recovery = page.getByTestId('signed-out');
  const supportCode = recovery.getByText('corr-401', { exact: true });
  await expect(supportCode).toBeHidden();
  await recovery.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(supportCode).toBeVisible();
});
