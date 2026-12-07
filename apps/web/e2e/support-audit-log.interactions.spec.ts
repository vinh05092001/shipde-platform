import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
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
    <AuthProvider><AppShell defaultOpen><SupportAuditLogPanel merchantId="${SHOP_ID}" /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('lists shop audit events under support consent, filters, paginates with keyset cursor, and passes axe', async ({
  page,
}) => {
  const seenQueries: string[] = [];

  await serve(
    page,
    (url) => {
      seenQueries.push(url.searchParams.toString());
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
  await expect(page.getByTestId(`audit-changes-${EVENT_1}`)).toContainText('ACTIVE');
  await expect(page.getByTestId(`audit-changes-${EVENT_1}`)).toContainText('INACTIVE');

  await page.getByTestId('support-audit-load-more').click();
  await expect(page.getByTestId(`support-audit-row-${EVENT_2}`)).toBeVisible();
  await expect(page.getByTestId(`audit-protected-${EVENT_2}`)).toBeVisible();
  await expect(page.getByTestId('support-audit-count')).toContainText('2 sự kiện');

  await page.getByLabel('Loại đối tượng').fill('Branch');
  await page.getByLabel('Từ thời điểm (RFC 3339)').fill('2026-12-01T00:00:00Z');
  await page.getByLabel('Đến trước thời điểm (RFC 3339)').fill('2026-12-06T23:59:59Z');
  await page.getByTestId('support-audit-apply').click();
  await expect(page.getByTestId('support-audit-count')).toContainText('1 sự kiện');
  expect(seenQueries.some((q) => q.includes('entity_type=Branch') && q.includes('from='))).toBe(
    true
  );

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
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
