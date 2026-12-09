import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  SUPPORT_ACCESS_GRANTS_PATH,
  SUPPORT_ACCESS_REQUESTS_PATH,
  SUPPORT_ACCESS_REVOKE_PATH,
} from '../src/features/support-access/support-access-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const GRANT_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';

const options = {
  list: `${SUPPORT_ACCESS_GRANTS_PATH}*`,
  at: '/settings/support-access',
  permissions: ['iam:shop_view', 'iam:shop_config'],
};

type Handler = Parameters<typeof serve>[1];
/** The owner's request log loads on mount; answer it with an empty page unless a test says otherwise. */
const withEmptyLog =
  (handler: Handler): Handler =>
  (url, route) =>
    url.pathname === SUPPORT_ACCESS_REQUESTS_PATH
      ? {
          status: 200,
          json: {
            data: { items: [], page: 1, page_size: 20, has_more: false },
            meta: { correlation_id: 'corr-req-empty' },
          },
        }
      : handler(url, route);

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import SupportAccessPage from './src/app/settings/support-access/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><SupportAccessPage /></AppShell></AuthProvider>);
  };
`);

test('grants support access with strict payload, revokes without body, and passes a11y', async ({
  page,
}) => {
  let grantedBody: Record<string, unknown> | null = null;
  let revokeBody: string | null = 'UNSET';

  await serve(
    page,
    withEmptyLog((url, route) => {
      const req = route.request();
      if (req.method() === 'POST' && url.pathname === SUPPORT_ACCESS_GRANTS_PATH) {
        grantedBody = req.postDataJSON() as Record<string, unknown>;
        return {
          status: 201,
          json: {
            data: {
              id: GRANT_ID,
              purpose: 'CARRIER_CONNECTION',
              scope: 'READ_ONLY',
              status: 'ACTIVE',
              granted_by: OWNER_ID,
              granted_at: '2026-12-05T10:00:00.000Z',
              expires_at: '2026-12-05T22:00:00.000Z',
              revoked_by: null,
              revoked_at: null,
            },
            meta: { correlation_id: 'corr-sec-grant-01' },
          },
        };
      }
      if (req.method() === 'POST' && url.pathname === SUPPORT_ACCESS_REVOKE_PATH) {
        revokeBody = req.postData();
        return {
          status: 200,
          json: {
            data: {
              id: GRANT_ID,
              purpose: 'CARRIER_CONNECTION',
              scope: 'READ_ONLY',
              status: 'REVOKED',
              granted_by: OWNER_ID,
              granted_at: '2026-12-05T10:00:00.000Z',
              expires_at: '2026-12-05T22:00:00.000Z',
              revoked_by: OWNER_ID,
              revoked_at: '2026-12-05T10:30:00.000Z',
            },
            meta: { correlation_id: 'corr-sec-revoke-01' },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    }),
    options
  );

  await expect(page.getByRole('heading', { name: 'Quyền truy cập hỗ trợ Ship Dễ' })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel('Mục đích hỗ trợ').selectOption('CARRIER_CONNECTION');
  await page.getByRole('button', { name: '12 giờ' }).click();
  await page.getByRole('button', { name: 'Cấp quyền hỗ trợ' }).click();

  await expect(page.getByTestId('support-access-feedback-success')).toContainText(
    'Hỗ trợ kết nối đơn vị vận chuyển'
  );
  await expect(page.getByRole('row', { name: /Đang hiệu lực/ })).toBeVisible();
  expect(grantedBody).toEqual({
    purpose: 'CARRIER_CONNECTION',
    duration_hours: 12,
    scope: 'READ_ONLY',
  });

  await page.getByRole('button', { name: 'Thu hồi quyền đang hoạt động' }).click();
  await expect(page.getByTestId('support-access-feedback-success')).toContainText(
    'Đã thu hồi quyền truy cập hỗ trợ'
  );
  await expect(page.getByRole('row', { name: /Đã thu hồi/ })).toBeVisible();
  expect(revokeBody).toBeNull();
});

test('shows safe warning banner on 409 conflict without leaking raw server text', async ({
  page,
}) => {
  allow(page, 409);
  await serve(
    page,
    withEmptyLog(() => ({
      status: 409,
      json: {
        error: { code: 'CONFLICT', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-sec-409' },
      },
    })),
    options
  );

  await page.getByRole('button', { name: 'Cấp quyền hỗ trợ' }).click();
  const warn = page.getByTestId('support-access-feedback-warn');
  await expect(warn).toContainText('đang có một quyền truy cập hỗ trợ còn hiệu lực');
  await expect(warn).toContainText('corr-sec-409');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('shows forbidden banner on 403 for non-owner role', async ({ page }) => {
  allow(page, 403);
  await serve(
    page,
    withEmptyLog(() => failure(403, 'FORBIDDEN')),
    options
  );

  await page.getByRole('button', { name: 'Cấp quyền hỗ trợ' }).click();
  const warn = page.getByTestId('support-access-feedback-warn');
  await expect(warn).toContainText('Chỉ Chủ cửa hàng');
  await expect(warn).toContainText('corr-403');
});

test('ends session cleanly on 401', async ({ page }) => {
  allow(page, 401);
  await serve(
    page,
    withEmptyLog(() => failure(401, 'SESSION_INVALID')),
    options
  );

  await page.getByRole('button', { name: 'Thu hồi quyền đang hoạt động' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

test('a non-owner role sees grant and revoke disabled and sends no POST', async ({ page }) => {
  const methods: string[] = [];
  await serve(
    page,
    (_url, route) => {
      methods.push(route.request().method());
      return failure(500, 'UNEXPECTED');
    },
    { ...options, permissions: ['iam:shop_view', 'reconciliation:run_review_audit'] }
  );
  await expect(page.getByTestId('support-access-owner-only')).toContainText('Chỉ Chủ cửa hàng');
  await expect(page.getByRole('button', { name: 'Cấp quyền hỗ trợ' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Thu hồi quyền đang hoạt động' })).toBeDisabled();
  await expect(page.getByLabel('Mục đích hỗ trợ')).toBeDisabled();
  await expect(page.getByTestId('support-request-log-forbidden')).toContainText('Chỉ Chủ cửa hàng');
  await page
    .getByLabel(/Thời lượng cấp quyền/)
    .press('Enter')
    .catch(() => {});
  expect(methods).toEqual([]);
});

const OPERATOR_ID = '33333333-3333-4333-8333-333333333333';
const ROUTE = '/api/v1/admin/shops/:merchantId/audit-logs';
const event = (n: number, outcome: 'ADMITTED' | 'DENIED_READ_ONLY', method = 'GET') => ({
  id: `44444444-4444-4444-8444-${String(n).padStart(12, '0')}`,
  support_grant_id: GRANT_ID,
  method,
  route_template: ROUTE,
  scope: 'READ_ONLY',
  outcome,
  actor_id: OPERATOR_ID,
  occurred_at: `2026-12-09T0${n % 10}:00:00.000Z`,
});

test('AC-SEC-02-14 each write grant needs a fresh choice after revoking the previous grant', async ({
  page,
}) => {
  const bodies: Record<string, unknown>[] = [];
  const writeGrant = {
    id: GRANT_ID,
    purpose: 'SUPPORT_REQUEST',
    scope: 'READ_WRITE',
    status: 'ACTIVE',
    granted_by: OWNER_ID,
    granted_at: '2026-12-09T10:00:00.000Z',
    expires_at: '2026-12-09T14:00:00.000Z',
    revoked_by: null,
    revoked_at: null,
  };
  await serve(
    page,
    (url, route) => {
      const req = route.request();
      if (req.method() === 'POST' && url.pathname === SUPPORT_ACCESS_GRANTS_PATH) {
        const sent = req.postDataJSON() as Record<string, unknown>;
        bodies.push(sent);
        return {
          status: 201,
          json: {
            data: {
              ...writeGrant,
              id: bodies.length === 1 ? GRANT_ID : '33333333-3333-4333-8333-333333333333',
              scope: sent.scope,
            },
            meta: { correlation_id: 'corr-sec-scope' },
          },
        };
      }
      if (req.method() === 'POST' && url.pathname === SUPPORT_ACCESS_REVOKE_PATH) {
        return {
          status: 200,
          json: {
            data: {
              ...writeGrant,
              status: 'REVOKED',
              revoked_by: OWNER_ID,
              revoked_at: '2026-12-09T10:30:00.000Z',
            },
            meta: { correlation_id: 'corr-sec-scope-revoke' },
          },
        };
      }
      if (url.pathname === SUPPORT_ACCESS_REQUESTS_PATH) {
        return {
          status: 200,
          json: {
            data: { items: [], page: 1, page_size: 20, has_more: false },
            meta: { correlation_id: 'corr-req-empty' },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    options
  );

  const readOnly = page.getByRole('radio', { name: /Chỉ xem/ });
  await expect(readOnly).toBeChecked();
  await page.getByRole('button', { name: '4 giờ', exact: true }).click();
  await page.getByRole('radio', { name: /Xem và thay đổi/ }).check();
  await page.getByRole('button', { name: 'Cấp quyền hỗ trợ' }).click();
  await expect(page.getByRole('row', { name: /Xem và thay đổi/ })).toBeVisible();

  await page.getByRole('button', { name: 'Thu hồi quyền đang hoạt động' }).click();
  await expect(page.getByRole('row', { name: /Đã thu hồi/ })).toBeVisible();
  await expect(readOnly).toBeChecked();
  await page.getByRole('button', { name: 'Cấp quyền hỗ trợ' }).click();
  await expect(page.getByRole('row', { name: /Chỉ xem/ })).toBeVisible();
  expect(bodies).toEqual([
    { purpose: 'SUPPORT_REQUEST', duration_hours: 4, scope: 'READ_WRITE' },
    { purpose: 'SUPPORT_REQUEST', duration_hours: 4, scope: 'READ_ONLY' },
  ]);
  await expect(page.getByTestId('support-request-log-empty')).toBeVisible();
});

test('AC-SEC-02-14 the owner reads the support request log, pages it and passes a11y', async ({
  page,
}) => {
  const pages: string[] = [];
  await serve(
    page,
    (url) => {
      if (url.pathname !== SUPPORT_ACCESS_REQUESTS_PATH) return failure(404, 'RESOURCE_NOT_FOUND');
      const at = url.searchParams.get('page') ?? '';
      pages.push(at);
      const items =
        at === '1'
          ? [event(2, 'DENIED_READ_ONLY', 'POST'), event(1, 'ADMITTED')]
          : [event(0, 'ADMITTED')];
      return {
        status: 200,
        json: {
          data: { items, page: Number(at), page_size: 2, has_more: at === '1' },
          meta: { correlation_id: `corr-req-${at}` },
        },
      };
    },
    options
  );

  const log = page.getByTestId('support-request-log');
  await expect(log.getByRole('row', { name: /Bị chặn \(chỉ xem\)/ })).toBeVisible();
  await expect(log.getByRole('row', { name: /Được phép/ })).toHaveCount(1);
  await expect(log).toContainText(ROUTE);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await log.getByRole('button', { name: 'Xem thêm' }).click();
  await expect(log.getByRole('row', { name: /Được phép/ })).toHaveCount(2);
  await expect(log.getByRole('button', { name: 'Xem thêm' })).toHaveCount(0);
  expect(pages).toEqual(['1', '2']);
});

test('AC-SEC-02-14 a broken or failed request log shows a safe error and retries', async ({
  page,
}) => {
  allow(page, 503);
  let calls = 0;
  await serve(
    page,
    (url) => {
      if (url.pathname !== SUPPORT_ACCESS_REQUESTS_PATH) return failure(404, 'RESOURCE_NOT_FOUND');
      calls += 1;
      if (calls === 1) return failure(503, 'SERVICE_UNAVAILABLE');
      return {
        status: 200,
        json: {
          data: {
            items: [{ ...event(1, 'ADMITTED'), route_template: `/x?phone=${SECRET}` }],
            page: 1,
            page_size: 20,
            has_more: false,
          },
          meta: { correlation_id: 'corr-req-bad' },
        },
      };
    },
    options
  );
  const error = page.getByTestId('support-request-log-error');
  await expect(error).toContainText('Không tải được nhật ký');
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-request-log-error')).toContainText('không đúng định dạng');
  await expect(page.locator('body')).not.toContainText(SECRET);
});
