import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { ExceptionOutcomeMetrics } from '@shipde/contracts';
import {
  EXCEPTION_OUTCOMES_PATH,
  EXCEPTION_TYPES,
} from '../src/features/exception-outcomes/exception-outcomes-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const options = { list: EXCEPTION_OUTCOMES_PATH, at: '/reports/exception-outcomes' };

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import ExceptionOutcomesPage from './src/app/reports/exception-outcomes/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ExceptionOutcomesPage /></AppShell></AuthProvider>);
  };
`);

function populatedMetrics(): ExceptionOutcomeMetrics {
  return {
    window: { from: '2026-11-05T10:00:00.000Z', to: '2026-12-05T10:00:00.000Z' },
    totals: {
      cases: 12,
      open: 2,
      rescued: 6,
      returned: 3,
      unresolved: 1,
      resolved: 10,
      rescue_rate_bps: 6000,
      avg_seconds_to_outcome: 5400,
      prevented_returns: 4,
    },
    by_type: [
      {
        exception_type: 'PICKUP_DELAY',
        cases: 3,
        open: 1,
        rescued: 2,
        returned: 0,
        unresolved: 0,
        resolved: 2,
        rescue_rate_bps: 10000,
        avg_seconds_to_outcome: 1800,
      },
      {
        exception_type: 'STUCK_IN_TRANSIT',
        cases: 2,
        open: 1,
        rescued: 0,
        returned: 0,
        unresolved: 1,
        resolved: 1,
        rescue_rate_bps: 0,
        avg_seconds_to_outcome: 7200,
      },
      {
        exception_type: 'DELIVERY_FAIL',
        cases: 7,
        open: 0,
        rescued: 4,
        returned: 3,
        unresolved: 0,
        resolved: 7,
        rescue_rate_bps: 5714,
        avg_seconds_to_outcome: 6000,
      },
      {
        exception_type: 'STATUS_MISMATCH',
        cases: 0,
        open: 0,
        rescued: 0,
        returned: 0,
        unresolved: 0,
        resolved: 0,
        rescue_rate_bps: null,
        avg_seconds_to_outcome: null,
      },
    ],
  };
}

function emptyMetrics(): ExceptionOutcomeMetrics {
  return {
    window: { from: '2026-11-28T10:00:00.000Z', to: '2026-12-05T10:00:00.000Z' },
    totals: {
      cases: 0,
      open: 0,
      rescued: 0,
      returned: 0,
      unresolved: 0,
      resolved: 0,
      rescue_rate_bps: null,
      avg_seconds_to_outcome: null,
      prevented_returns: 0,
    },
    by_type: EXCEPTION_TYPES.map((exception_type) => ({
      exception_type,
      cases: 0,
      open: 0,
      rescued: 0,
      returned: 0,
      unresolved: 0,
      resolved: 0,
      rescue_rate_bps: null,
      avg_seconds_to_outcome: null,
    })),
  };
}

const reply = (data: ExceptionOutcomeMetrics, correlationId = 'outcomes-ok') => ({
  status: 200,
  json: { data, meta: { correlation_id: correlationId, evaluated_at: '2026-12-05T10:00:00.000Z' } },
});

test('shows KPIs, per-type table, switches period presets and passes a11y', async ({ page }) => {
  const seen = await serve(
    page,
    (url) => (url.searchParams.has('from') ? reply(emptyMetrics()) : reply(populatedMetrics())),
    options
  );

  await expect(page.getByTestId('kpi-rescue-rate')).toHaveText('60,0%');
  await expect(page.getByTestId('kpi-prevented-returns')).toHaveText('4');
  await expect(page.getByTestId('kpi-avg-duration')).toHaveText('1 giờ 30 phút');
  await expect(page.getByTestId('kpi-total-cases')).toHaveText('12');
  await expect(page.getByRole('row', { name: /Giao thất bại/ })).toContainText('57,14%');
  expect(seen.map((u) => u.search)).toEqual(['']);

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: '7 ngày gần nhất' }).click();
  await expect(page.getByTestId('outcomes-empty')).toBeVisible();
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveText('Chưa có dữ liệu');
  expect(seen.length).toBe(2);
  expect(seen[1].searchParams.has('from')).toBe(true);
  expect(seen[1].searchParams.has('to')).toBe(true);
});

test('drops arithmetically inconsistent payload and recovers on retry', async ({ page }) => {
  let first = true;
  await serve(
    page,
    () => {
      const data = populatedMetrics();
      if (first) {
        first = false;
        data.totals.cases = 999;
      }
      return reply(data);
    },
    options
  );

  await expect(page.getByTestId('state-error')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveText('60,0%');
});

test('403 shows forbidden panel and hides report data', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  const panel = page.getByTestId('state-forbidden');
  await expect(panel).toBeVisible();
  await expect(panel).not.toContainText(SECRET);
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveCount(0);
});

test('401 ends session and displays sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});
