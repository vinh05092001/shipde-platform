import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  SUPPORT_ACCESS_GRANTS_PATH,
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
    (url, route) => {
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
    },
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
    () => ({
      status: 409,
      json: {
        error: { code: 'CONFLICT', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-sec-409' },
      },
    }),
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
  await serve(page, () => failure(403, 'FORBIDDEN'), options);

  await page.getByRole('button', { name: 'Cấp quyền hỗ trợ' }).click();
  const warn = page.getByTestId('support-access-feedback-warn');
  await expect(warn).toContainText('Chỉ Chủ cửa hàng');
  await expect(warn).toContainText('corr-403');
});

test('ends session cleanly on 401', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);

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
  await page
    .getByLabel(/Thời lượng cấp quyền/)
    .press('Enter')
    .catch(() => {});
  expect(methods).toEqual([]);
});
