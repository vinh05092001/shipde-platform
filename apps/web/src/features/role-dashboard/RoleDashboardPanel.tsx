'use client';

import React, { useContext } from 'react';
import Link from 'next/link';
import {
  Clock,
  FileSpreadsheet,
  LayoutDashboard,
  Lock,
  Package,
  RotateCcw,
  Plus,
  RefreshCw,
  Siren,
  Truck,
  UserPlus,
} from 'lucide-react';
import { ShellPermissions } from '@/components/shell/AppShell';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatTile, type StatTileProps } from '@/components/ui/StatTile';
import { isQuietDay, type RoleDashboardError, type RoleDashboardPayload } from './api';
import { FAILURE_TEXT, FAILURE_TITLE, formatClock, formatCount, SCOPE_TEXT } from './labels';
import { DEFAULT_PERIOD, PERIODS, type Period, usePeriodParam } from './period';
import { LatestShipments, OrdersChart, TodoCard } from './DashboardSections';
import { buildTodos, chartDays } from './todo';
import { type DashboardExtras, useDashboardExtras } from './useDashboardExtras';
import { type DashboardView, useRoleDashboard } from './useRoleDashboard';

export interface RoleDashboardBodyProps {
  view: DashboardView;
  onReload: () => void;
  period?: Period;
  onPeriodChange?: (next: Period) => void;
  permissions?: readonly string[];
  /** The companion reads (D22); absent ones are treated as not permitted. */
  extras?: DashboardExtras;
  retryExtras?: { shipments: () => void; todo: () => void };
}

const NO_EXTRAS: DashboardExtras = {
  shipments: { phase: 'off' },
  pickups: { phase: 'off' },
  cod: { phase: 'off' },
};
const NO_RETRY = { shipments: () => undefined, todo: () => undefined };

const PERIOD_LABEL: Record<Period, string> = { today: 'Hôm nay', '7d': '7 ngày' };

function PeriodChips({ period, onChange }: { period: Period; onChange?: (p: Period) => void }) {
  return (
    <div
      role="group"
      aria-label="Kỳ"
      className="flex shrink-0 rounded-lg border border-(--border-subtle) bg-(--bg-card) p-0.5"
    >
      {PERIODS.map((p) => (
        <button
          key={p}
          type="button"
          aria-pressed={p === period}
          onClick={() => onChange?.(p)}
          data-testid={`role-dashboard-period-${p}`}
          className={`console-chip console-label rounded-md px-3 py-1.5 whitespace-nowrap transition-colors duration-(--motion-fast) ease-(--ease-out) ${p === period ? 'bg-(--primary) text-white' : 'text-(--text-secondary) hover:bg-(--bg-subtle)'}`}
        >
          {PERIOD_LABEL[p]}
        </button>
      ))}
    </div>
  );
}

function FailurePanel({ error, onReload }: { error: RoleDashboardError; onReload: () => void }) {
  const forbidden = error.kind === 'forbidden';
  return (
    <EmptyState
      kind="error"
      icon={forbidden ? Lock : undefined}
      testId={forbidden ? 'state-forbidden' : `role-dashboard-error-${error.kind}`}
      title={forbidden ? 'Bạn không có quyền xem tổng quan' : FAILURE_TITLE[error.kind]}
      description={
        forbidden
          ? 'Liên hệ chủ cửa hàng để được cấp quyền xem tổng quan.'
          : FAILURE_TEXT[error.kind]
      }
      details={error.correlationId}
      action={
        <div className="flex flex-wrap gap-2">
          {forbidden && (
            <Link href="/" className="btn-secondary">
              Về bảng điều khiển
            </Link>
          )}
          {error.kind === 'expired' ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => window.location.reload()}
            >
              Tải lại trang
            </button>
          ) : (
            <button type="button" className="btn-secondary" onClick={onReload}>
              Thử lại
            </button>
          )}
        </div>
      }
    />
  );
}

type Tile = StatTileProps & { key: string };

/** D25: a left stripe in the tile's tone, so urgency reads before the number. */
const STRIPE: Record<NonNullable<StatTileProps['tone']>, string> = {
  neutral: '[&_.kpi-tile]:border-l-4 [&_.kpi-tile]:border-l-(--border-strong)',
  ok: '[&_.kpi-tile]:border-l-4 [&_.kpi-tile]:border-l-(--status-ok-text)',
  warn: '[&_.kpi-tile]:border-l-4 [&_.kpi-tile]:border-l-(--status-warn-text)',
  risk: '[&_.kpi-tile]:border-l-4 [&_.kpi-tile]:border-l-(--status-risk-text)',
  info: '[&_.kpi-tile]:border-l-4 [&_.kpi-tile]:border-l-(--status-info-text)',
  brand: '[&_.kpi-tile]:border-l-4 [&_.kpi-tile]:border-l-(--brand-500)',
};

/**
 * D25: Đơn → Quá hạn → Sắp đến hạn → Hoàn chờ nhận; null sections are omitted (D12). Each tile
 * opens its list, pre-filtered where the list reads a filter from the address (`due_state`).
 * All eight figures stay visible as tile numbers or footnotes.
 */
function tilesOf({ data }: RoleDashboardPayload, period: Period): Tile[] {
  const { orders, exceptions, returns } = data;
  const today = period === 'today';
  const tiles: Tile[] = [
    {
      key: 'orders',
      label: today ? 'Đơn hôm nay' : 'Đơn 7 ngày',
      icon: Package,
      tone: 'brand',
      value: today ? orders.created_today : orders.created_last_7_days,
      href: '/orders',
      footnote: today
        ? `7 ngày: ${formatCount(orders.created_last_7_days)}`
        : `Hôm nay: ${formatCount(orders.created_today)}`,
      valueTestId: `role-dashboard-orders-${today ? 'created_today' : 'created_last_7_days'}`,
    },
  ];
  if (exceptions) {
    tiles.push(
      {
        key: 'exceptions-overdue',
        label: 'Ngoại lệ quá hạn',
        icon: Siren,
        // Any overdue case is a risk; zero stays neutral (no colour without a reason).
        tone: exceptions.overdue > 0 ? 'risk' : 'neutral',
        value: exceptions.overdue,
        href: '/exceptions?due_state=OVERDUE',
        footnote: `Đang mở: ${formatCount(exceptions.open)}`,
        valueTestId: 'role-dashboard-exceptions-overdue',
      },
      {
        key: 'exceptions-due-soon',
        label: 'Sắp đến hạn (< 4 giờ)',
        icon: Clock,
        tone: exceptions.due_soon > 0 ? 'warn' : 'neutral',
        value: exceptions.due_soon,
        href: '/exceptions?due_state=DUE_SOON',
        footnote: `Mới hôm nay: ${formatCount(exceptions.opened_today)}`,
        valueTestId: 'role-dashboard-exceptions-due-soon',
      }
    );
  }
  if (returns) {
    tiles.push({
      key: 'returns',
      label: 'Hoàn chờ nhận',
      icon: RotateCcw,
      tone: returns.expected > 0 ? 'info' : 'neutral',
      value: returns.expected,
      href: '/returns/expected',
      footnote: `Nhận hôm nay: ${formatCount(returns.received_today)}`,
      valueTestId: 'role-dashboard-returns-expected',
    });
  }
  return tiles;
}

const createOrder = (
  <Link href="/orders/new" className="btn-primary" data-testid="role-dashboard-create-order">
    <Plus aria-hidden="true" className="h-4 w-4" />
    Tạo đơn
  </Link>
);

/** Names of the companion reads, for the to-do card's one retry line. */
const EXTRA_NAME = { pickups: 'lịch lấy hàng', cod: 'đối soát COD' } as const;

/**
 * Pure SCR-DASH-01 body (D12–D16, D21–D25): one header row, the KPI tiles for the authorized
 * sections, then "Việc cần làm ngay" beside "Đơn 7 ngày qua", then "Vận đơn mới nhất". A section
 * or card the role may not read is omitted, never zero, never a 403. The lookup id shows on errors.
 */
export function RoleDashboardBody({
  view,
  onReload,
  period = DEFAULT_PERIOD,
  onPeriodChange,
  permissions = [],
  extras = NO_EXTRAS,
  retryExtras = NO_RETRY,
}: RoleDashboardBodyProps) {
  const canCreateOrder = permissions.includes('order:view_create');
  const canConnectCarrier = permissions.includes('iam:connect_observe_token');
  const canInviteStaff = permissions.includes('iam:manage_users');
  const hasSetupSteps = canCreateOrder || canConnectCarrier || canInviteStaff;
  const ready = view.phase === 'ready' ? view.dashboard : null;
  const [firstLoad, setFirstLoad] = React.useState(true);
  const reload = () => {
    setFirstLoad(false);
    onReload();
  };
  const loading = view.phase === 'loading';
  const scope = ready ? SCOPE_TEXT[ready.data.scope] : null;

  const header = (
    <PageHeader
      title="Tổng quan"
      icon={LayoutDashboard}
      description="Việc cần theo dõi hôm nay trong phạm vi bạn được xem."
      filters={
        <>
          <PeriodChips period={period} onChange={onPeriodChange} />
          {scope && (
            <span
              title={scope.description}
              data-testid="role-dashboard-scope"
              className="console-label badge-info shrink-0 rounded-full px-3 py-1 whitespace-nowrap"
            >
              {scope.label}
              <span className="sr-only">. {scope.description}</span>
            </span>
          )}
        </>
      }
      meta={
        <>
          {ready && (
            <time
              dateTime={ready.evaluatedAt}
              data-testid="role-dashboard-evaluated-at"
              className="text-meta whitespace-nowrap text-(--text-secondary) tabular-nums"
            >
              <span className="hidden sm:inline">Cập nhật </span>
              {formatClock(ready.evaluatedAt)}
            </time>
          )}
          <button
            type="button"
            aria-label="Tải lại"
            title="Tải lại"
            onClick={reload}
            disabled={loading}
            data-testid="role-dashboard-reload"
            className="shell-icon-button rounded-lg p-2 text-(--text-secondary) transition-colors duration-(--motion-fast) hover:bg-(--bg-subtle) hover:text-(--text-primary) disabled:cursor-wait"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 ${loading ? 'motion-safe:animate-spin' : ''}`}
            />
          </button>
        </>
      }
      primaryAction={canCreateOrder ? createOrder : undefined}
    />
  );

  if (view.phase === 'loading') {
    return (
      <div className="console-stack">
        {header}
        <div role="status" aria-busy="true" className="console-stack">
          <span className="sr-only">Đang tải số liệu tổng quan hôm nay</span>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-30" />
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-5">
            <Skeleton className="h-60 lg:col-span-3" />
            <Skeleton className="h-60 lg:col-span-2" />
          </div>
        </div>
      </div>
    );
  }
  if (view.phase === 'failed') {
    return (
      <div className="console-stack">
        {header}
        <FailurePanel error={view.error} onReload={onReload} />
      </div>
    );
  }

  const { data } = view.dashboard;
  const quiet = isQuietDay(data);
  const todos = buildTodos({
    data,
    pickups: extras.pickups.phase === 'ready' ? extras.pickups.value : null,
    cod: extras.cod.phase === 'ready' ? extras.cod.value : null,
  });
  const todoLoading = extras.pickups.phase === 'loading' || extras.cod.phase === 'loading';
  const todoFailed = (['pickups', 'cod'] as const)
    .filter((k) => extras[k].phase === 'failed')
    .map((k) => EXTRA_NAME[k]);
  // A new shop's quiet day offers its first steps where the work would be.
  const setup =
    quiet && hasSetupSteps ? (
      <div role="status" className="space-y-3 px-4 py-5" data-testid="role-dashboard-empty">
        <div>
          <h3 className="font-semibold text-(--text-primary)">Chưa có việc cần xử lý</h3>
          <p className="text-meta text-(--text-muted)">
            Chọn một bước để bắt đầu vận hành cửa hàng.
          </p>
        </div>
        <ul aria-label="Các bước bắt đầu" className="flex flex-wrap gap-2">
          {canConnectCarrier && (
            <li>
              <Link href="/settings/carriers" className="btn-secondary">
                <Truck size={16} aria-hidden="true" />
                Kết nối hãng vận chuyển
              </Link>
            </li>
          )}
          {canCreateOrder && (
            <li>
              <Link href="/orders/source-imports" className="btn-secondary">
                <FileSpreadsheet size={16} aria-hidden="true" />
                Nhập Excel
              </Link>
            </li>
          )}
          {canInviteStaff && (
            <li>
              <Link href="/settings/users" className="btn-secondary">
                <UserPlus size={16} aria-hidden="true" />
                Mời nhân viên
              </Link>
            </li>
          )}
        </ul>
      </div>
    ) : undefined;
  const tiles = tilesOf(view.dashboard, period);
  return (
    <div className="console-stack">
      {header}
      <section
        aria-label="Số liệu chính"
        className="role-dashboard-figures"
        data-testid="role-dashboard-ready"
      >
        <div
          className={`grid grid-cols-2 gap-3 ${tiles.length > 2 ? 'lg:grid-cols-4' : ''} ${firstLoad ? 'kpi-intro' : ''}`}
        >
          {tiles.map(({ key, ...tile }, index) => (
            <div key={key} className={`min-w-0 ${STRIPE[tile.tone ?? 'neutral']}`}>
              <StatTile {...tile} index={index} testId={`role-dashboard-tile-${key}`} />
            </div>
          ))}
        </div>
      </section>
      <div className="grid items-stretch gap-4 lg:grid-cols-5">
        <TodoCard
          className="lg:col-span-3"
          items={todos}
          loading={todoLoading}
          failed={todoFailed}
          onRetry={retryExtras.todo}
          setup={setup}
        />
        <OrdersChart
          className="lg:col-span-2"
          days={chartDays(data.business_date, data.orders.created_by_day)}
        />
      </div>
      <LatestShipments state={extras.shipments} onRetry={retryExtras.shipments} />
    </div>
  );
}

/** Stateful SCR-DASH-01 panel bound to one session token (mount with `key={token}`). */
export function RoleDashboardPanel({ token, onExpired }: { token: string; onExpired: () => void }) {
  const { view, reload } = useRoleDashboard(token, onExpired);
  const [period, setPeriod] = usePeriodParam();
  const permissions = useContext(ShellPermissions) ?? NO_PERMISSIONS;
  const ready = view.phase === 'ready' ? view.dashboard : null;
  const { extras, retry } = useDashboardExtras(
    token,
    permissions,
    ready?.data.business_date ?? null,
    ready?.evaluatedAt ?? null
  );
  return (
    <RoleDashboardBody
      view={view}
      onReload={reload}
      period={period}
      onPeriodChange={setPeriod}
      permissions={permissions}
      extras={extras}
      retryExtras={retry}
    />
  );
}

const NO_PERMISSIONS: readonly string[] = [];
