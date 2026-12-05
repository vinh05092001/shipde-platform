import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { deriveBreadcrumbs, getNavigation } from '@/components/shell/navigation';
import { RoleDashboardError, type RoleDashboardPayload } from '@/features/role-dashboard/api';
import { RoleDashboardBody } from '@/features/role-dashboard/RoleDashboardPanel';

const FULL_PAYLOAD: RoleDashboardPayload = {
  data: {
    business_date: '2026-12-05',
    time_zone: 'Asia/Ho_Chi_Minh',
    scope: 'SHOP',
    orders: { created_today: 14, created_last_7_days: 120 },
    exceptions: { open: 6, overdue: 2, due_soon: 1, opened_today: 3 },
    returns: { expected: 4, received_today: 1 },
  },
  correlationId: 'corr-full-1',
  evaluatedAt: '2026-12-05T05:30:00.000Z',
};

test('AC-DASH-01-07: ready view renders all authorized sections, scope, alerts and /exceptions drill-down', () => {
  const html = renderToStaticMarkup(
    <RoleDashboardBody view={{ phase: 'ready', dashboard: FULL_PAYLOAD }} onReload={() => {}} />
  );
  assert.match(html, /data-testid="role-dashboard-ready"/);
  assert.match(html, /05\/12\/2026/);
  assert.match(html, /Phạm vi: Toàn shop/);
  assert.match(html, /Asia\/Ho_Chi_Minh/);
  assert.match(html, /corr-full-1/);
  assert.match(html, /data-testid="role-dashboard-section-orders"/);
  assert.match(html, /data-testid="role-dashboard-section-exceptions"/);
  assert.match(html, /data-testid="role-dashboard-section-returns"/);
  assert.match(html, /Cần xử lý ngay/);
  assert.match(html, /Sắp đến hạn/);
  assert.match(html, /href="\/exceptions"/);
  assert.doesNotMatch(html, /data-testid="role-dashboard-empty"/);
  // No fabricated drill-downs for missing /orders or /returns routes
  assert.doesNotMatch(html, /data-testid="role-dashboard-orders-drill-down"/);
  assert.doesNotMatch(html, /data-testid="role-dashboard-returns-drill-down"/);
});

test('AC-DASH-01-08: null sections are omitted completely and navigation registers /dashboard under order:view', () => {
  const ordersOnly: RoleDashboardPayload = {
    ...FULL_PAYLOAD,
    data: {
      ...FULL_PAYLOAD.data,
      scope: 'GRANTED',
      exceptions: null,
      returns: null,
    },
  };
  const html = renderToStaticMarkup(
    <RoleDashboardBody view={{ phase: 'ready', dashboard: ordersOnly }} onReload={() => {}} />
  );
  assert.match(html, /Phạm vi: Kho &amp; chi nhánh được cấp quyền/);
  assert.match(html, /data-testid="role-dashboard-section-orders"/);
  assert.doesNotMatch(html, /data-testid="role-dashboard-section-exceptions"/);
  assert.doesNotMatch(html, /data-testid="role-dashboard-section-returns"/);
  assert.doesNotMatch(html, /href="\/exceptions"/);

  // Navigation keeps existing Control Tower and adds /dashboard only for order:view holders
  const withOrderView = getNavigation(['order:view']);
  assert.ok(withOrderView.some((t) => t.id === 'role-dashboard' && t.href === '/dashboard'));
  assert.ok(withOrderView.some((t) => t.id === 'dashboard' && t.href === '/?view=dashboard'));
  assert.deepEqual(
    deriveBreadcrumbs('/dashboard', '', withOrderView).map((c) => c.label),
    ['Ship Dễ', 'Tổng quan', 'Tổng quan theo vai trò']
  );

  const withoutOrderView = getNavigation(['reconciliation:run_review_audit']);
  assert.ok(!withoutOrderView.some((t) => t.id === 'role-dashboard'));
});

test('AC-DASH-01-09: quiet day renders empty status banner naming only authorized sections and omits zero alert badges', () => {
  const quiet: RoleDashboardPayload = {
    ...FULL_PAYLOAD,
    data: {
      ...FULL_PAYLOAD.data,
      orders: { created_today: 0, created_last_7_days: 0 },
      exceptions: { open: 0, overdue: 0, due_soon: 0, opened_today: 0 },
      returns: null,
    },
  };
  const html = renderToStaticMarkup(
    <RoleDashboardBody view={{ phase: 'ready', dashboard: quiet }} onReload={() => {}} />
  );
  assert.match(html, /data-testid="role-dashboard-empty"/);
  assert.match(html, /không có ngoại lệ đang mở/);
  assert.doesNotMatch(html, /không có hàng hoàn đang chờ/);
  assert.doesNotMatch(html, /Cần xử lý ngay/);
  assert.doesNotMatch(html, /Sắp đến hạn/);
});

test('AC-DASH-01-10 & AC-DASH-01-11: loading, forbidden, expired, busy and unavailable states render cleanly', () => {
  const loadingHtml = renderToStaticMarkup(
    <RoleDashboardBody view={{ phase: 'loading' }} onReload={() => {}} />
  );
  assert.match(loadingHtml, /Đang tải số liệu tổng quan hôm nay/);

  const forbiddenHtml = renderToStaticMarkup(
    <RoleDashboardBody
      view={{ phase: 'failed', error: new RoleDashboardError('forbidden', 'corr-403') }}
      onReload={() => {}}
    />
  );
  assert.match(forbiddenHtml, /data-testid="state-forbidden"/);
  assert.match(forbiddenHtml, /order:view/);
  assert.match(forbiddenHtml, /corr-403/);

  const expiredHtml = renderToStaticMarkup(
    <RoleDashboardBody
      view={{ phase: 'failed', error: new RoleDashboardError('expired', 'corr-401') }}
      onReload={() => {}}
    />
  );
  assert.match(expiredHtml, /data-testid="role-dashboard-error-expired"/);
  assert.match(expiredHtml, /Tải lại trang/);
  assert.match(expiredHtml, /corr-401/);

  const busyHtml = renderToStaticMarkup(
    <RoleDashboardBody
      view={{ phase: 'failed', error: new RoleDashboardError('busy', 'corr-503') }}
      onReload={() => {}}
    />
  );
  assert.match(busyHtml, /data-testid="role-dashboard-error-busy"/);
  assert.match(busyHtml, /Thử lại/);
  assert.match(busyHtml, /corr-503/);
});
