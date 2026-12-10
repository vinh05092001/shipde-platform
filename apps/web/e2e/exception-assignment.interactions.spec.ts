import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { exceptionAssignmentPath } from '../src/features/exception-assignment/exception-assignment-api';
import { allow, failure, ORIGIN, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';
import { item, list } from './exception-workbox-fixtures';

const CASE_ID = '11111111-1111-4111-8111-111111111111';
const USER_A = '22222222-2222-4222-8222-222222222222';

const options = {
  list: '/api/v1/exceptions/*',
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

const workbox = `${ORIGIN}/api/v1/exceptions?*`;
function unexpectedAction(): never {
  throw new Error('Unexpected assignment request');
}

test.beforeEach(async ({ page }) => {
  await page.route(workbox, (route) => route.fulfill(list([item(1, { id: CASE_ID })])));
});

test('a 404 read shows the missing case and hides the assignment form', async ({ page }) => {
  allow(page, 404);
  await page.route(workbox, (route) => route.fulfill(failure(404, 'RESOURCE_NOT_FOUND')));
  await serve(page, unexpectedAction, options);
  await expect(page.getByTestId('state-record-not-found')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận phân công' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('a forbidden read hides the assignment form', async ({ page }) => {
  allow(page, 403);
  await page.route(workbox, (route) => route.fulfill(failure(403, 'FORBIDDEN')));
  await serve(page, unexpectedAction, options);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xác nhận phân công' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('a case absent from the visible workbox shows the missing state', async ({ page }) => {
  const statuses: (string | null)[] = [];
  await page.route(workbox, (route) => {
    const status = new URL(route.request().url()).searchParams.get('status');
    statuses.push(status);
    return route.fulfill(list(status ? [] : [item(1)]));
  });
  await serve(page, unexpectedAction, options);
  const missing = page.getByTestId('state-record-not-found');
  await expect(missing.getByRole('link')).toHaveAttribute('href', '/exceptions');
  await expect(page.getByRole('button', { name: 'Xác nhận phân công' })).toHaveCount(0);
  expect(statuses).toEqual([null, 'RESCUED', 'RETURNED', 'UNRESOLVED']);
});

test('assigns exception case, recovers from 409 VERSION_CONFLICT using current_version, and passes a11y', async ({
  page,
}) => {
  const bodies: { assignee_user_id: string; version: number }[] = [];

  await serve(
    page,
    (url, route) => {
      if (
        route.request().method() === 'POST' &&
        url.pathname === exceptionAssignmentPath(CASE_ID)
      ) {
        const body = route.request().postDataJSON() as {
          assignee_user_id: string;
          version: number;
        };
        bodies.push(body);
        if (body.version === 1) {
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
    options
  );

  allow(page, 409);

  await expect(
    page.getByRole('heading', { name: 'Phân công xử lý sự cố giao hàng' })
  ).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel(/Mã nhân sự phụ trách/).fill(USER_A);
  await page.getByRole('button', { name: 'Xác nhận phân công' }).click();

  const warn = page.getByTestId('exception-assign-feedback-warn');
  await expect(warn).toContainText('v3');
  await expect(warn).toContainText('corr-exc03-409');
  await expect(page.locator('body')).not.toContainText(SECRET);

  await page.getByRole('button', { name: 'Áp dụng phiên bản v3' }).click();
  await page.getByRole('button', { name: 'Xác nhận phân công' }).click();

  await expect(page.getByTestId('exception-assign-feedback-success')).toContainText('v4');
  await expect(page.getByTestId('exception-assign-summary')).toContainText(USER_A);
  expect(bodies).toEqual([
    { assignee_user_id: USER_A, version: 1 },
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

  await page.getByLabel(/Mã nhân sự phụ trách/).fill(USER_A);
  await page.getByRole('button', { name: 'Xác nhận phân công' }).click();
  const warn = page.getByTestId('exception-assign-feedback-warn');
  await expect(warn).toContainText('ngoài phạm vi chi nhánh/kho');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('401 on assign ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);

  await page.getByLabel(/Mã nhân sự phụ trách/).fill(USER_A);
  await page.getByRole('button', { name: 'Xác nhận phân công' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});
