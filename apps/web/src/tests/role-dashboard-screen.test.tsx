import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { deriveBreadcrumbs, getNavigation } from '@/components/shell/navigation';
import { RoleDashboardError, type RoleDashboardPayload } from '@/features/role-dashboard/api';
import { RoleDashboardBody } from '@/features/role-dashboard/RoleDashboardPanel';
import { hrefWithPeriod, parsePeriod } from '@/features/role-dashboard/period';

/** The opening tag carrying a data-testid, whatever the attribute order. */
function tagOf(html: string, testId: string): string {
  const tag = new RegExp(`<[a-z]+ [^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0];
  assert.ok(tag, `no element with data-testid="${testId}"`);
  return tag;
}

const FULL_PAYLOAD: RoleDashboardPayload = {
  data: {
    business_date: '2026-12-05',
    time_zone: 'Asia/Ho_Chi_Minh',
    scope: 'SHOP',
    orders: {
      created_today: 14,
      created_last_7_days: 120,
      created_by_day: [18, 20, 15, 22, 13, 18, 14],
    },
    exceptions: { open: 6, overdue: 2, due_soon: 1, opened_today: 3 },
    returns: { expected: 4, received_today: 1 },
  },
  correlationId: 'corr-full-1',
  evaluatedAt: '2026-12-05T05:30:00.000Z',
};

test('AC-DASH-01-07: ready view renders one header row, clickable KPI tiles, alerts and no lookup id', () => {
  const html = renderToStaticMarkup(
    <RoleDashboardBody view={{ phase: 'ready', dashboard: FULL_PAYLOAD }} onReload={() => {}} />
  );
  assert.match(html, /data-testid="role-dashboard-ready"/);
  assert.equal(html.match(/<h1/g)?.length, 1);
  assert.match(html, /<h1[^>]*>Tổng quan<\/h1>/);
  assert.match(html, /data-testid="role-dashboard-scope"[^>]*>Toàn shop/);
  assert.match(html, /datetime="2026-12-05T05:30:00.000Z"/i);
  assert.match(html, /Cập nhật <\/span>12:30/);
  // Success hides the lookup id (kept on error states only)
  assert.doesNotMatch(html, /corr-full-1|Mã tra cứu/);
  // Four tiles in order Đơn → Quá hạn → Sắp đến hạn → Hoàn, each a link to its list (D25)
  const tiles = [...html.matchAll(/data-testid="role-dashboard-tile-([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tiles, ['orders', 'exceptions-overdue', 'exceptions-due-soon', 'returns']);
  // Each tile is one link: label, final figure for assistive tech, then its footnote
  assert.match(html, />Đơn hôm nay<\/span><span class="sr-only"> 14. <\/span>.*>7 ngày: 120</);
  assert.match(html, />Ngoại lệ quá hạn<.*<span class="sr-only"> 2. <\/span>.*>Đang mở: 6</);
  assert.match(
    html,
    />Sắp đến hạn \(&lt; 4 giờ\)<.*<span class="sr-only"> 1. <\/span>.*>Mới hôm nay: 3</
  );
  assert.match(tagOf(html, 'role-dashboard-tile-orders'), /href="\/orders"/);
  const overdue = tagOf(html, 'role-dashboard-tile-exceptions-overdue');
  assert.match(overdue, /href="\/exceptions\?due_state=OVERDUE"/);
  // Overdue tile carries the risk tone (left stripe)
  assert.match(overdue, /data-tone="risk"/);
  assert.match(
    tagOf(html, 'role-dashboard-tile-exceptions-due-soon'),
    /href="\/exceptions\?due_state=DUE_SOON"/
  );
  assert.match(tagOf(html, 'role-dashboard-tile-returns'), /href="\/returns\/expected"/);
  // The lone "Xử lý ngoại lệ" button is gone: the to-do list carries each action (D23)
  assert.doesNotMatch(html, /role-dashboard-exceptions-drill-down/);
  assert.match(tagOf(html, 'role-dashboard-todo-overdue'), /<li/);
  assert.doesNotMatch(html, /data-testid="role-dashboard-empty"/);
  // No "Tạo đơn" without order:view_create
  assert.doesNotMatch(html, /role-dashboard-create-order/);
});

test('AC-DASH-01-07: period chips switch the orders tile between today and 7 days', () => {
  const week = renderToStaticMarkup(
    <RoleDashboardBody
      view={{ phase: 'ready', dashboard: FULL_PAYLOAD }}
      onReload={() => {}}
      period="7d"
    />
  );
  assert.match(tagOf(week, 'role-dashboard-period-7d'), /aria-pressed="true"/);
  assert.match(tagOf(week, 'role-dashboard-period-today'), /aria-pressed="false"/);
  assert.match(week, />Đơn 7 ngày<\/span><span class="sr-only"> 120. <\/span>.*>Hôm nay: 14</);
  assert.match(week, /data-testid="role-dashboard-orders-created_last_7_days">120</);
  assert.equal(parsePeriod('?period=7d'), '7d');
  assert.equal(parsePeriod('?period=30d'), 'today');
  assert.equal(parsePeriod(''), 'today');
  const at = { pathname: '/dashboard', search: '?x=1', hash: '' };
  assert.equal(hrefWithPeriod(at, '7d'), '/dashboard?x=1&period=7d');
  assert.equal(hrefWithPeriod({ ...at, search: '?period=7d' }, 'today'), '/dashboard');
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
  assert.match(html, /data-testid="role-dashboard-scope"[^>]*>Chi nhánh được cấp/);
  assert.match(html, /data-testid="role-dashboard-tile-orders"/);
  assert.doesNotMatch(html, /role-dashboard-tile-exceptions/);
  assert.doesNotMatch(html, /role-dashboard-tile-returns/);
  assert.doesNotMatch(html, /href="\/exceptions/);
  assert.doesNotMatch(html, /role-dashboard-todo-(overdue|due-soon|returns)/);

  // Navigation offers /dashboard only to order:view holders; the sample Control Tower entry is gone
  const withOrderView = getNavigation(['order:view']);
  assert.ok(withOrderView.some((t) => t.id === 'role-dashboard' && t.href === '/dashboard'));
  assert.ok(!withOrderView.some((t) => t.href === '/?view=dashboard'));
  assert.deepEqual(
    deriveBreadcrumbs('/dashboard', '', withOrderView).map((c) => c.label),
    ['Ship Dễ', 'Tổng quan']
  );

  const withoutOrderView = getNavigation(['reconciliation:run_review_audit']);
  assert.ok(!withoutOrderView.some((t) => t.id === 'role-dashboard'));
});

test('AC-DASH-01-09: quiet day offers permitted setup links and omits zero alerts', () => {
  const quiet: RoleDashboardPayload = {
    ...FULL_PAYLOAD,
    data: {
      ...FULL_PAYLOAD.data,
      orders: { created_today: 0, created_last_7_days: 0, created_by_day: [0, 0, 0, 0, 0, 0, 0] },
      exceptions: { open: 0, overdue: 0, due_soon: 0, opened_today: 0 },
      returns: null,
    },
  };
  const html = renderToStaticMarkup(
    <RoleDashboardBody
      view={{ phase: 'ready', dashboard: quiet }}
      onReload={() => {}}
      permissions={['order:view_create', 'iam:manage_users', 'iam:connect_observe_token']}
    />
  );
  assert.match(html, /data-testid="role-dashboard-empty"/);
  assert.match(html, /Chưa có việc cần xử lý/);
  assert.match(html, /href="\/settings\/carriers"/);
  assert.match(html, /href="\/settings\/users"/);
  const limited = renderToStaticMarkup(
    <RoleDashboardBody view={{ phase: 'ready', dashboard: quiet }} onReload={() => {}} />
  );
  assert.doesNotMatch(limited, /href="\/(orders|settings)\//);
  // Without setup steps the to-do card is the green all-clear
  assert.match(limited, /data-testid="role-dashboard-todo-clear"/);
  assert.match(limited, /Không có việc gấp/);
  // One primary CTA: the header keeps "Tạo đơn", the setup steps do not repeat it
  assert.equal(html.match(/role-dashboard-create-order/g)?.length, 1);
  assert.match(tagOf(html, 'role-dashboard-create-order'), /href="\/orders\/new"/);
  assert.match(html, /href="\/orders\/source-imports"[^>]*>.*?Nhập Excel<\/a>/);
  assert.doesNotMatch(html, /status-risk-text|role-dashboard-todo-overdue/);
  assert.match(html, /Chưa có đơn nào trong 7 ngày qua/);
});

test('AC-DASH-01-10 & AC-DASH-01-11: loading, forbidden, expired, busy and unavailable states render cleanly', () => {
  const loadingHtml = renderToStaticMarkup(
    <RoleDashboardBody view={{ phase: 'loading' }} onReload={() => {}} />
  );
  assert.match(loadingHtml, /Đang tải số liệu tổng quan hôm nay/);
  assert.match(loadingHtml, /aria-busy="true"/);
  assert.match(tagOf(loadingHtml, 'role-dashboard-reload'), /disabled=""/);

  const forbiddenHtml = renderToStaticMarkup(
    <RoleDashboardBody
      view={{ phase: 'failed', error: new RoleDashboardError('forbidden', 'corr-403') }}
      onReload={() => {}}
    />
  );
  assert.match(forbiddenHtml, /data-testid="state-forbidden"/);
  assert.doesNotMatch(forbiddenHtml, /order:view/);
  assert.match(forbiddenHtml, /Liên hệ chủ cửa hàng để được cấp quyền xem tổng quan/);
  assert.match(forbiddenHtml, /<details/);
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
