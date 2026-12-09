import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { RETENTION_POLICIES_PATH } from '../src/features/privacy-retention/retention-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';

const options = {
  list: RETENTION_POLICIES_PATH,
  at: '/settings/privacy',
  permissions: ['iam:shop_view', 'iam:shop_config'],
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import PrivacyRetentionPage from './src/app/settings/privacy/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><PrivacyRetentionPage /></AppShell></AuthProvider>);
  };
`);

function defaultPolicies() {
  return [
    { data_class: 'SOURCE_ORDER_PII', retention_days: null, updated_by: null, updated_at: null },
    {
      data_class: 'IMPORT_RAW_FILES',
      retention_days: 365,
      updated_by: OWNER_ID,
      updated_at: '2026-12-05T10:00:00.000Z',
    },
    { data_class: 'EXPORT_FILES', retention_days: null, updated_by: null, updated_at: null },
    { data_class: 'EVIDENCE_MEDIA', retention_days: null, updated_by: null, updated_at: null },
  ];
}

test('loads four retention classes, updates via PUT with integer days, turns off to null, and passes a11y', async ({
  page,
}) => {
  const puts: Record<string, unknown>[] = [];

  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        return {
          status: 200,
          json: { data: defaultPolicies(), meta: { correlation_id: 'corr-ret-get' } },
        };
      }
      if (req.method() === 'PUT') {
        const body = req.postDataJSON() as { data_class: string; retention_days: number | null };
        puts.push(body);
        return {
          status: 200,
          json: {
            data: {
              data_class: body.data_class,
              retention_days: body.retention_days,
              updated_by: OWNER_ID,
              updated_at: '2026-12-05T12:00:00.000Z',
            },
            meta: { correlation_id: 'corr-ret-put' },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    options
  );

  await expect(
    page.getByRole('heading', { name: 'Chính sách lưu giữ & bảo mật dữ liệu' })
  ).toBeVisible();
  await expect(page.getByTestId('retention-card-IMPORT_RAW_FILES')).toContainText('365 ngày');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  const piiCard = page.getByTestId('retention-card-SOURCE_ORDER_PII');
  await piiCard.getByRole('button', { name: '180d' }).click();
  await piiCard.getByRole('button', { name: 'Lưu thời hạn' }).click();

  await expect(page.getByTestId('retention-feedback-success')).toContainText('180 ngày');
  await expect(piiCard).toContainText('180 ngày');

  await piiCard.getByRole('button', { name: 'Tắt tự động xóa' }).click();
  await expect(page.getByTestId('retention-feedback-success')).toContainText('Đã tắt tự động xóa');
  expect(puts).toEqual([
    { data_class: 'SOURCE_ORDER_PII', retention_days: 180 },
    { data_class: 'SOURCE_ORDER_PII', retention_days: null },
  ]);
});

test('shows safe warning on 403 PUT for read-only viewer without leaking raw text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'GET') {
        return {
          status: 200,
          json: { data: defaultPolicies(), meta: { correlation_id: 'corr-ret-get' } },
        };
      }
      return {
        status: 403,
        json: {
          error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
          meta: { correlation_id: 'corr-ret-put-403' },
        },
      };
    },
    options
  );

  const exportCard = page.getByTestId('retention-card-EXPORT_FILES');
  await exportCard.getByRole('button', { name: '90d' }).click();
  await exportCard.getByRole('button', { name: 'Lưu thời hạn' }).click();

  const warn = page.getByTestId('retention-feedback-warn');
  await expect(warn).toContainText('corr-ret-put-403');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('shows ForbiddenPanel on 403 GET and ends session on 401', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  await expect(page.getByText(/chưa được cấp quyền xem cấu hình lưu giữ/)).toBeVisible();
  await expect(page.getByText('corr-403')).toBeVisible();
});

test('401 on GET ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

test('a view-only role (OPS_CSKH: iam:shop_view) sees the policies but cannot send a PUT', async ({
  page,
}) => {
  const methods: string[] = [];
  await serve(
    page,
    (_url, route) => {
      methods.push(route.request().method());
      return {
        status: 200,
        json: { data: defaultPolicies(), meta: { correlation_id: 'corr-ret-get' } },
      };
    },
    { ...options, permissions: ['iam:shop_view'] }
  );
  const piiCard = page.getByTestId('retention-card-SOURCE_ORDER_PII');
  await expect(piiCard).toBeVisible();
  await expect(page.getByTestId('retention-read-only')).toContainText('Chỉ xem');
  await expect(piiCard.getByRole('button', { name: 'Lưu thời hạn' })).toBeDisabled();
  await expect(piiCard.getByRole('button', { name: '180d' })).toBeDisabled();
  await expect(piiCard.getByLabel(/Số ngày lưu giữ/)).toBeDisabled();
  await expect(
    page
      .getByTestId('retention-card-IMPORT_RAW_FILES')
      .getByRole('button', { name: 'Tắt tự động xóa' })
  ).toBeDisabled();
  expect(methods.filter((m) => m !== 'GET')).toEqual([]);
});
