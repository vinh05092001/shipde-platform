import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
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

let css: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const from = resolve('src/app/globals.css');
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  css = (await postcss([tailwind()]).process(await readFile(from, 'utf8'), { from })).css;
});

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
    (url) => {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (from && to) {
        const spanDays = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
        if (spanDays === 7) return reply(emptyMetrics());
      }
      return reply(populatedMetrics());
    },
    options
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addStyleTag({ content: css });
  await expect(
    page.getByRole('heading', { level: 1, name: 'Báo cáo xử lý đơn giao lỗi' })
  ).toHaveCount(1);
  const table = page.getByRole('table', { name: 'Chi tiết theo loại ngoại lệ' });
  await expect(table.getByRole('row', { name: /Giao thất bại/ })).toHaveCSS('display', 'table-row');
  await expect(table).not.toContainText(/DELIVERY_FAIL|STUCK_IN_TRANSIT/);
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveText('60,0%');
  await expect(page.getByTestId('kpi-prevented-returns')).toHaveText('4');
  await expect(page.getByTestId('kpi-avg-duration')).toHaveText('1 giờ 30 phút');
  await expect(page.getByTestId('kpi-total-cases')).toHaveText('12');
  await expect(page.getByRole('row', { name: /Giao thất bại/ })).toContainText('57,14%');
  await expect(page.getByRole('button', { name: 'Mặc định (30 ngày)' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(seen.map((u) => u.search)).toEqual(['']);

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: '7 ngày gần nhất' }).click();
  await expect(page.getByTestId('outcomes-empty').getByRole('status')).toContainText(
    'Chưa có ca ngoại lệ trong khoảng thời gian này'
  );
  await expect(
    page.locator('[data-tone="neutral"]').filter({ has: page.getByTestId('kpi-total-cases') })
  ).toHaveCount(1);
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveText('Chưa có dữ liệu');
  await expect(page.getByRole('button', { name: '7 ngày gần nhất' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(seen.length).toBe(2);
  expect(seen[1].searchParams.has('from')).toBe(true);
  expect(seen[1].searchParams.has('to')).toBe(true);
  expect(
    Math.round(
      (Date.parse(seen[1].searchParams.get('to')!) -
        Date.parse(seen[1].searchParams.get('from')!)) /
        86_400_000
    )
  ).toBe(7);

  await page.getByRole('button', { name: '30 ngày gần nhất' }).click();
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveText('60,0%');
  await expect(page.getByRole('button', { name: '30 ngày gần nhất' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(seen.length).toBe(3);
  expect(
    Math.round(
      (Date.parse(seen[2].searchParams.get('to')!) -
        Date.parse(seen[2].searchParams.get('from')!)) /
        86_400_000
    )
  ).toBe(30);

  await page.getByRole('button', { name: '90 ngày gần nhất' }).click();
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveText('60,0%');
  await expect(page.getByRole('button', { name: '90 ngày gần nhất' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(seen.length).toBe(4);
  expect(
    Math.round(
      (Date.parse(seen[3].searchParams.get('to')!) -
        Date.parse(seen[3].searchParams.get('from')!)) /
        86_400_000
    )
  ).toBe(90);

  await page.getByRole('button', { name: 'Mặc định (30 ngày)' }).click();
  await expect(page.getByRole('button', { name: 'Mặc định (30 ngày)' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(seen.length).toBe(5);
  expect(seen[4].search).toBe('');
});

test('390px breakdown stacks all data in keyboard-reachable cards without overflow and passes axe', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serve(page, () => reply(populatedMetrics()), options);
  await page.addStyleTag({ content: css });
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveText('60,0%');

  const scrollRegion = page.getByTestId('outcomes-by-type-scroll');
  await expect(scrollRegion).toBeVisible();
  await expect(scrollRegion).toHaveAttribute('tabindex', '0');
  await expect(scrollRegion).toHaveAttribute('role', 'region');
  await expect(scrollRegion).toHaveAttribute('aria-label', 'Bảng chi tiết theo loại ngoại lệ');

  const table = scrollRegion.getByRole('table', { name: 'Chi tiết theo loại ngoại lệ' });
  const first = table.getByRole('row', { name: /Chậm lấy hàng/ });
  const last = table.getByRole('row', { name: /Lệch trạng thái/ });
  await expect(table.getByRole('row')).toHaveCount(5);
  for (const row of [first, last]) {
    await expect(row).toHaveCSS('display', 'block');
    await expect(row.getByRole('cell')).toHaveCount(7);
    await expect(row.getByText('Thời gian TB', { exact: true })).toBeVisible();
  }
  await expect(last.getByRole('cell').last()).toContainText('Chưa có dữ liệu');
  expect(await first.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await last.evaluate((el) => el.getBoundingClientRect().top)
  );

  const dimensions = await scrollRegion.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);

  const refresh = page.getByRole('button', { name: 'Làm mới' });
  await refresh.focus();
  await page.keyboard.press('Tab');
  await expect(scrollRegion).toBeFocused();
  await expect(scrollRegion).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('ArrowRight');
  await expect(scrollRegion).toBeFocused();
  expect(await scrollRegion.evaluate((el) => el.scrollLeft)).toBe(0);
});

test('400 shows validation hint without leaking server text and recovers on retry', async ({
  page,
}) => {
  allow(page, 400);
  let first = true;
  await serve(
    page,
    () => {
      if (first) {
        first = false;
        return failure(400, 'VALIDATION_ERROR');
      }
      return reply(populatedMetrics());
    },
    options
  );

  const panel = page.getByTestId('state-error');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(
    'Khoảng thời gian quá rộng hoặc không hợp lệ. Hãy chọn khoảng ngắn hơn (tối đa 92 ngày).'
  );
  const support = panel.getByText('corr-400', { exact: true });
  await expect(support).toBeHidden();
  await panel.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
  await expect(panel).not.toContainText(SECRET);
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveCount(0);

  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveText('60,0%');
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
  await expect(panel.getByRole('status')).toContainText(
    'Vai trò của bạn chưa được cấp quyền xem báo cáo hiệu quả xử lý ngoại lệ.'
  );
  const support = panel.getByText('corr-403', { exact: true });
  await expect(support).toBeHidden();
  await panel.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
  await expect(panel).not.toContainText(SECRET);
  await expect(page.getByTestId('kpi-rescue-rate')).toHaveCount(0);
});

test('401 ends session and displays sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  const signedOut = page.getByTestId('signed-out');
  const support = signedOut.getByText('corr-401', { exact: true });
  await expect(support).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
});
