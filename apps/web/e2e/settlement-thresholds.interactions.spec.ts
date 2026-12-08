import { checkInfoHint } from './info-hint';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.use({ hasTouch: true });

test.describe.configure({ mode: 'serial' });

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/reconciliation/settlement-thresholds/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/settlement-thresholds');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
    )
  );
};`;

registerLedgerHarness(APP);

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const DRAFT_ID = '22222222-2222-4222-8222-222222222222';
const AUTHOR_ID = '33333333-3333-4333-8333-333333333333';
const APPROVER_ID = '44444444-4444-4444-8444-444444444444';
const API_MATCH = /\/api\/v1\/policies\/settlement-thresholds/;

test('creates draft, approves draft, queries effective version, and passes axe', async ({
  page,
}) => {
  let items = [
    {
      id: DRAFT_ID,
      carrier_account_id: ACCOUNT_ID,
      version: 1,
      status: 'DRAFT',
      minimum_remittance_vnd: 500000,
      source_reference: 'HĐ GHN 2026 Điều 4.1',
      effective_from: '2026-12-06',
      created_by: AUTHOR_ID,
      created_at: '2026-12-05T10:00:00.000Z',
      approved_by: null as string | null,
      approved_at: null as string | null,
    },
  ];

  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      // The API CORS policy allows X-Correlation-Id only; X-Request-Id blocked every call (P1).
      expect(route.request().headers()['x-request-id']).toBeUndefined();
      expect(route.request().headers()['x-correlation-id']).toBeTruthy();
      if (method === 'GET' && url.pathname === '/api/v1/policies/settlement-thresholds') {
        return {
          status: 200,
          json: {
            data: items,
            meta: { correlation_id: 'corr-list-1', page: 1, page_size: 50 },
          },
        };
      }
      if (
        method === 'POST' &&
        url.pathname === `/api/v1/policies/settlement-thresholds/${DRAFT_ID}/approve`
      ) {
        expect(route.request().postData()).toBeNull();
        items = [
          {
            ...items[0],
            status: 'APPROVED',
            approved_by: APPROVER_ID,
            approved_at: '2026-12-05T12:00:00.000Z',
          },
        ];
        return {
          status: 200,
          json: { data: items[0], meta: { correlation_id: 'corr-approve-1' } },
        };
      }
      if (method === 'GET' && url.pathname === '/api/v1/policies/settlement-thresholds/effective') {
        return {
          status: 200,
          json: { data: items[0], meta: { correlation_id: 'corr-eff-1' } },
        };
      }
      return failure(404, 'NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('HĐ GHN 2026 Điều 4.1')).toBeVisible();
  const rule = page.getByRole('button', { name: 'Cách áp dụng' });
  await rule.tap();
  await expect(rule).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(/Kiểm tra một lần theo tài khoản hãng/)).toBeVisible();
  await rule.tap();
  await expect(rule).toHaveAttribute('aria-expanded', 'false');
  await checkInfoHint(page, 'Thông tin: Tạo bản nháp', /Bản nháp chỉ có hiệu lực/);
  await checkInfoHint(page, 'Thông tin: Ngưỡng hiệu lực', /Phiên bản đã duyệt gần nhất/);
  await checkInfoHint(page, 'Thông tin: Phiên bản', /Theo tài khoản hãng, phiên bản mới nhất/);
  await expect(page.getByText(/500\.000\s*[₫đ]/).first()).toBeVisible();

  await page.getByRole('button', { name: 'Phê duyệt' }).click();
  await expect(page.getByText(/Đã phê duyệt phiên bản v1/)).toBeVisible();
  await expect(page.getByText('corr-approve-1')).toHaveCount(0);
  await expect(page.getByText('Đã khóa bất biến')).toBeVisible();

  await page.getByLabel('Tài khoản tra cứu').fill(ACCOUNT_ID);
  await page.getByRole('button', { name: 'Tra cứu ngưỡng' }).click();
  await expect(page.getByText(/Đang áp dụng v1/)).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows safe DEC-013 self-review forbidden message without echoing server text', async ({
  page,
}) => {
  allow(page, 403);

  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      if (method === 'GET' && url.pathname === '/api/v1/policies/settlement-thresholds') {
        return {
          status: 200,
          json: {
            data: [
              {
                id: DRAFT_ID,
                carrier_account_id: ACCOUNT_ID,
                version: 1,
                status: 'DRAFT',
                minimum_remittance_vnd: 500000,
                source_reference: 'HĐ GHN 2026',
                effective_from: '2026-12-06',
                created_by: AUTHOR_ID,
                created_at: '2026-12-05T10:00:00.000Z',
                approved_by: null,
                approved_at: null,
              },
            ],
            meta: { correlation_id: 'corr-list-2', page: 1, page_size: 50 },
          },
        };
      }
      return failure(403, 'SELF_REVIEW_FORBIDDEN');
    },
    { match: API_MATCH }
  );

  await page.getByRole('button', { name: 'Phê duyệt' }).click();
  await expect(page.getByText(/Người lập bản nháp không thể tự phê duyệt/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('empty list shows one line and a create action', async ({ page }) => {
  await serve(
    page,
    () => ({
      status: 200,
      json: { data: [], meta: { correlation_id: 'corr-empty', page: 1, page_size: 50 } },
    }),
    { match: API_MATCH }
  );

  const empty = page.getByTestId('thresholds-empty');
  await expect(empty).toContainText('Chưa có ngưỡng chuyển khoản.');
  await expect(empty.getByRole('link', { name: 'Tạo bản nháp' })).toBeVisible();
  await expect(page.getByText('corr-empty')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ngưỡng chuyển khoản');
  // AC-SET-02-13: the account-level BR-MIS-01 notice is always visible, not only inside the toggle.
  await expect(
    page.getByRole('note').filter({ hasText: 'Áp dụng theo tài khoản hãng' })
  ).toBeVisible();
});
