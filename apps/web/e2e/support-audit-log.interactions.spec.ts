import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { applyAuditStyles } from './audit-log-fixtures';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const SHOP_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_1 = '22222222-2222-4222-8222-222222222222';
const EVENT_2 = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const API_MATCH = new RegExp(`/api/v1/admin/shops/${SHOP_ID}/audit-logs`);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { SupportAuditLogPanel } from './src/features/support-audit-log/SupportAuditLogPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/admin/shops/${SHOP_ID}/audit-logs');
  createRoot(document.getElementById('root')).render(
    <React.StrictMode><AuthProvider><AppShell defaultOpen><SupportAuditLogPanel merchantId="${SHOP_ID}" /></AppShell></AuthProvider></React.StrictMode>
  );
};`;

registerLedgerHarness(APP);

test('lists shop audit events under support consent, filters, paginates with keyset cursor, and passes axe', async ({
  page,
}) => {
  // Count dispatches even if Strict Mode aborts the first fetch before routing sees it.
  const reads = await page.evaluateHandle((path) => {
    const queries: string[] = [];
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString(), location.href);
      if (url.pathname === path) queries.push(url.search);
      return fetch(input, init);
    };
    return queries;
  }, `/api/v1/admin/shops/${SHOP_ID}/audit-logs`);

  await serve(
    page,
    (url) => {
      if (url.searchParams.get('cursor') === 'cursor-p2') {
        return {
          status: 200,
          json: {
            success: true,
            data: {
              items: [
                {
                  id: EVENT_2,
                  occurred_at: '2026-12-06T00:30:00Z',
                  action: 'support_access.audit_log_read',
                  entity_type: 'support_access_grant',
                  entity_id: SHOP_ID,
                  actor_user_id: ACTOR_ID,
                  before: null,
                  after: null,
                  protected_changes: true,
                },
              ],
              next_cursor: null,
            },
            meta: { correlation_id: 'corr-sup-p2' },
          },
        };
      }
      return {
        status: 200,
        json: {
          success: true,
          data: {
            items: [
              {
                id: EVENT_1,
                occurred_at: '2026-12-06T01:15:00Z',
                action: 'BRANCH_DEACTIVATED',
                entity_type: 'Branch',
                entity_id: SHOP_ID,
                actor_user_id: ACTOR_ID,
                before: { status: 'ACTIVE' },
                after: { status: 'INACTIVE' },
                protected_changes: false,
              },
            ],
            next_cursor: 'cursor-p2',
          },
          meta: { correlation_id: 'corr-sup-p1' },
        },
      };
    },
    { match: API_MATCH }
  );

  await expect(page.getByTestId('support-audit-governance-notice')).toContainText(
    'support_access.audit_log_read'
  );
  await expect(page.getByTestId(`support-audit-row-${EVENT_1}`)).toBeVisible();
  expect(await reads.jsonValue()).toEqual(['?limit=25']);
  await expect(page.getByTestId(`support-audit-row-${EVENT_1}`)).toContainText(
    'Tạm ngưng chi nhánh'
  );
  await expect(page.getByTestId(`support-audit-row-${EVENT_1}`)).toContainText(
    'Người dùng 44444444…'
  );
  await expect(page.getByTestId(`support-audit-row-${EVENT_1}`)).not.toContainText(ACTOR_ID);
  await expect(page.getByTestId(`audit-changes-${EVENT_1}`)).toBeHidden();
  await page
    .getByTestId(`support-audit-row-${EVENT_1}`)
    .getByRole('button', { name: 'Xem thay đổi' })
    .click();
  await expect(page.getByTestId(`audit-changes-${EVENT_1}`)).toContainText('ACTIVE');
  await expect(page.getByTestId(`audit-changes-${EVENT_1}`)).toContainText('INACTIVE');

  await page.getByTestId('support-audit-load-more').click();
  await expect(page.getByTestId(`support-audit-row-${EVENT_2}`)).toBeVisible();
  await expect(page.getByTestId(`support-audit-row-${EVENT_2}`)).toContainText(
    'Đọc nhật ký cửa hàng qua quyền hỗ trợ'
  );
  await page
    .getByTestId(`support-audit-row-${EVENT_2}`)
    .getByRole('button', { name: 'Xem thay đổi' })
    .click();
  await expect(page.getByTestId(`audit-protected-${EVENT_2}`)).toBeVisible();
  await expect(page.getByTestId('support-audit-count')).toContainText('2 sự kiện');

  await page.getByLabel('Loại đối tượng').fill('Branch');
  const from = page.getByLabel('Từ thời điểm');
  const to = page.getByLabel('Đến trước thời điểm');
  await expect(from).toHaveAttribute('type', 'datetime-local');
  await expect(to).toHaveAttribute('type', 'datetime-local');
  await from.fill('2026-12-01T00:00');
  await to.fill('2026-12-01T00:00');
  await page.getByTestId('support-audit-apply').click();
  await expect(to).toHaveAttribute('aria-invalid', 'true');
  await to.fill('2026-12-06T23:59:59');
  await page.getByTestId('support-audit-apply').click();
  await expect(page.getByTestId('support-audit-count')).toContainText('1 sự kiện');
  expect((await reads.jsonValue()).map((q) => Object.fromEntries(new URLSearchParams(q)))).toEqual([
    { limit: '25' },
    { limit: '25', cursor: 'cursor-p2' },
    {
      limit: '25',
      entity_type: 'Branch',
      from: '2026-12-01T00:00:00+07:00',
      to: '2026-12-06T23:59:59+07:00',
    },
  ]);

  await applyAuditStyles(page);
  await expect(page.locator('main').last()).toHaveCSS('padding-left', '24px');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('main').last()).toHaveCSS('padding-left', '16px');
  await expect(page.getByTestId(`support-audit-row-${EVENT_1}`)).toHaveCSS('display', 'grid');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('a refused cursor restarts once and a deliberate refresh reads once', async ({ page }) => {
  allow(page, 400);
  let firstPages = 0;
  const seen = await serve(
    page,
    (url) => {
      if (url.searchParams.has('cursor')) return failure(400, 'INVALID_CURSOR');
      firstPages++;
      return {
        json: {
          success: true,
          data: {
            items: [
              {
                id: EVENT_1,
                occurred_at: '2026-12-06T01:15:00Z',
                action: 'support_access.request',
                entity_type: 'support_access_grant',
                entity_id: SHOP_ID,
                actor_user_id: ACTOR_ID,
              },
            ],
            next_cursor: 'old-cursor',
          },
          meta: { correlation_id: `restart-${firstPages}` },
        },
      };
    },
    { match: API_MATCH }
  );
  await expect(page.getByTestId(`support-audit-row-${EVENT_1}`)).toContainText(
    'Truy cập cửa hàng qua quyền hỗ trợ'
  );
  await page.getByTestId('support-audit-load-more').click();
  await expect(page.getByTestId('support-audit-restarted')).toBeVisible();
  await page.getByTestId('support-audit-refresh').click();
  await expect(page.getByText('restart-3')).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật').click();
  await expect(page.getByText('restart-3')).toBeVisible();
  await expect(page.getByTestId('support-audit-restarted')).toHaveCount(0);
  expect(seen.map((url) => url.searchParams.get('cursor'))).toEqual([
    null,
    'old-cursor',
    null,
    null,
  ]);
});

test('shows distinct FEAT-SEC-02 consent required alert on 403 SUPPORT_ACCESS_REQUIRED without raw server text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(
    page,
    () => ({
      status: 403,
      json: {
        success: false,
        error: { code: 'SUPPORT_ACCESS_REQUIRED', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-sup-403' },
      },
    }),
    { match: API_MATCH }
  );

  await expect(page.getByTestId('support-audit-consent-required')).toBeVisible();
  await expect(page.getByTestId('support-audit-consent-required')).toContainText(
    'chấp thuận hỗ trợ'
  );
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('handles 401 session expiry cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
});
