import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const ACC_1 = '11111111-1111-4111-8111-111111111111';
const ACC_2 = '22222222-2222-4222-8222-222222222222';
const WEIGHT_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const API_MATCH = /\/api\/v1\/shipping-options\/(recommendation-weights|comparison)/;

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { RecommendationBreakdownPanel } from './src/features/recommendation-breakdown/RecommendationBreakdownPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/shipping-options/recommendation-breakdown');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><RecommendationBreakdownPanel /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('loads shop weights, compares quotes with score/reason breakdown, and passes axe', async ({
  page,
}) => {
  await serve(
    page,
    (url) => {
      if (url.pathname.endsWith('/recommendation-weights')) {
        return {
          status: 200,
          json: {
            data: {
              id: WEIGHT_ID,
              version: 2,
              source: 'SHOP',
              cost_weight: 70,
              speed_weight: 20,
              reliability_weight: 10,
              created_by: USER_ID,
              created_at: '2026-12-06T01:00:00Z',
            },
            meta: { correlation_id: 'corr-w-1' },
          },
        };
      }
      return {
        status: 200,
        json: {
          data: {
            results: [],
            truncated: false,
            compared_at: '2026-12-06T02:30:00Z',
            history: { available: false, reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE' },
            options: [
              {
                carrier_account_id: ACC_1,
                carrier_code: 'GHN',
                service_code: 'EXP',
                total_fee_vnd: 40000,
                sla_days: { min_days: 1, max_days: 1 },
                expires_at: '2026-12-06T05:00:00Z',
                balanced_score: 50,
                badges: ['FASTEST'],
                historical_performance: null,
              },
              {
                carrier_account_id: ACC_2,
                carrier_code: 'GHTK',
                service_code: 'ECO',
                total_fee_vnd: 20000,
                sla_days: { min_days: 3, max_days: 4 },
                expires_at: '2026-12-06T05:00:00Z',
                balanced_score: 50,
                badges: ['CHEAPEST'],
                historical_performance: null,
              },
            ],
          },
          meta: { correlation_id: 'corr-cmp-1' },
        },
      };
    },
    { match: API_MATCH }
  );

  await expect(page.getByTestId('rec-weights-profile-card')).toContainText('77.8%');
  await page.getByTestId('rec-breakdown-submit').click();

  await expect(page.getByTestId('rec-breakdown-results')).toBeVisible();
  const scrollRegion = page.getByRole('region', { name: 'Chi tiết điểm đề xuất theo tuyến' });
  await expect(scrollRegion).toHaveAttribute('tabindex', '0');
  await expect(page.getByTestId('rec-row-ECO')).toContainText('78/100');
  await expect(page.getByTestId('rec-row-EXP')).toContainText('22/100');

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(page.getByText(/shipment:quote_carrier/i)).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('handles 401 session expiry cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
});

test('marks and focuses the rejected route fields without sending a comparison', async ({
  page,
}) => {
  const seen = await serve(
    page,
    (url) =>
      url.pathname.endsWith('/recommendation-weights')
        ? {
            status: 200,
            json: {
              data: {
                id: WEIGHT_ID,
                version: 2,
                source: 'SHOP',
                cost_weight: 70,
                speed_weight: 20,
                reliability_weight: 10,
                created_by: USER_ID,
                created_at: '2026-12-06T01:00:00Z',
              },
              meta: { correlation_id: 'corr-w-1' },
            },
          }
        : { status: 500, json: {} },
    { match: API_MATCH }
  );

  const province = page.getByLabel('Tỉnh lấy hàng');
  const ward = page.getByLabel('Phường/Xã lấy hàng');
  await province.fill('');
  await ward.fill('');
  await page.getByTestId('rec-breakdown-submit').click();

  const error = page.getByTestId('rec-breakdown-error');
  await expect(error).toHaveAttribute('role', 'alert');
  const errorId = await error.getAttribute('id');
  for (const field of [province, ward]) {
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAttribute('aria-describedby', errorId ?? '');
  }
  await expect(page.getByLabel('Quận/Huyện lấy hàng')).not.toHaveAttribute('aria-invalid', 'true');
  await expect(province).toBeFocused();
  expect(seen.some((url) => url.pathname.endsWith('/comparison'))).toBe(false);

  await province.fill('79');
  await expect(province).not.toHaveAttribute('aria-invalid', 'true');
  await expect(ward).toHaveAttribute('aria-invalid', 'true');
});
