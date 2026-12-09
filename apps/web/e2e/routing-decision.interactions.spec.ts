import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const ACC_1 = '11111111-1111-4111-8111-111111111111';
const ACC_2 = '22222222-2222-4222-8222-222222222222';
const API_MATCH = /\/api\/v1\/shipping-options\/routing-decision/;

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { RoutingDecisionPanel } from './src/features/routing-decision/RoutingDecisionPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/shipping-options/routing-decision');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><RoutingDecisionPanel /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

const OPT_EXP = {
  carrier_account_id: ACC_1,
  carrier_code: 'GHN',
  service_code: 'EXP',
  total_fee_vnd: 35000,
  sla_days: { min_days: 1, max_days: 2 },
  expires_at: '2026-12-06T03:00:00.000Z',
  balanced_score: 88,
  badges: ['FASTEST'],
  historical_performance: null,
};

const OPT_ECO = {
  carrier_account_id: ACC_2,
  carrier_code: 'GHTK',
  service_code: 'ECO',
  total_fee_vnd: 22000,
  sla_days: { min_days: 3, max_days: 4 },
  expires_at: '2026-12-06T03:00:00.000Z',
  balanced_score: 74,
  badges: ['CHEAPEST'],
  historical_performance: null,
};

test('runs shop policy routing, applies inline override on fallback option, and passes axe', async ({
  page,
}) => {
  await serve(
    page,
    (_url, route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as {
        override?: { carrier_account_id: string; service_code: string };
      };
      const isOverride = body.override?.service_code === 'ECO';
      return {
        status: 200,
        json: {
          data: {
            results: [],
            truncated: false,
            compared_at: '2026-12-06T02:30:00.000Z',
            decision: {
              strategy: 'FASTEST',
              source: isOverride ? 'OVERRIDE' : 'POLICY',
              selected: isOverride ? OPT_ECO : OPT_EXP,
              fallback: isOverride ? [OPT_EXP] : [OPT_ECO],
              override: isOverride
                ? {
                    carrier_account_id: ACC_2,
                    service_code: 'ECO',
                    status: 'APPLIED',
                    reason_code: null,
                  }
                : null,
              reason_code: null,
              policy: { source: 'SHOP', version: 2 },
              weights: {
                id: null,
                version: 0,
                source: 'DEFAULT',
                cost_weight: 50,
                speed_weight: 30,
                reliability_weight: 20,
                reliability_applied: false,
              },
            },
          },
          meta: { correlation_id: isOverride ? 'corr-rd-ov' : 'corr-rd-pol' },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByTestId('routing-decision-run').click();
  await expect(page.getByTestId('routing-selected-option')).toContainText('EXP');
  await expect(page.getByTestId('routing-fallback-table')).toContainText('ECO');

  await page.getByTestId('routing-override-btn-ECO').click();
  await expect(page.getByTestId('routing-override-status')).toContainText('Đã áp dụng ghi đè');
  await expect(page.getByTestId('routing-selected-option')).toContainText('ECO');

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows distinct 409 AUTO_ROUTING_DISABLED alert without echoing raw server text', async ({
  page,
}) => {
  allow(page, 409);
  await serve(
    page,
    () => ({
      status: 409,
      json: {
        error: { code: 'AUTO_ROUTING_DISABLED', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-rd-409' },
      },
    }),
    { match: API_MATCH }
  );

  await page.getByTestId('routing-decision-run').click();
  await expect(page.getByTestId('routing-auto-disabled')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('handles 401 session expiry cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByTestId('routing-decision-run').click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
});

test('marks and focuses every rejected field without sending a decision', async ({ page }) => {
  const seen = await serve(page, () => ({ status: 500, json: {} }), { match: API_MATCH });

  const district = page.getByLabel('Quận/Huyện lấy hàng');
  const weight = page.getByLabel('Cân nặng (g)');
  await district.fill('');
  await weight.fill('0');
  await page.getByTestId('routing-decision-run').click();

  const error = page.getByTestId('routing-decision-validation');
  await expect(error).toHaveAttribute('role', 'alert');
  const errorId = await error.getAttribute('id');
  for (const field of [district, weight]) {
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAttribute('aria-describedby', errorId ?? '');
  }
  await expect(page.getByLabel('Tỉnh lấy hàng')).not.toHaveAttribute('aria-invalid', 'true');
  await expect(district).toBeFocused();
  expect(seen).toHaveLength(0);

  await district.fill('760');
  await expect(district).not.toHaveAttribute('aria-invalid', 'true');
  await expect(weight).toHaveAttribute('aria-invalid', 'true');
});
