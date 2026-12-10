'use client';

import React, { useContext } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  FileSpreadsheet,
  LayoutDashboard,
  Package,
  RotateCcw,
  ListChecks,
  Plus,
  RefreshCw,
  Truck,
  UserPlus,
} from 'lucide-react';
import { ShellPermissions } from '@/components/shell/AppShell';
import { CorrelationId, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatTile, type StatTileProps } from '@/components/ui/StatTile';
import { isQuietDay, type RoleDashboardError, type RoleDashboardPayload } from './api';
import { FAILURE_TEXT, FAILURE_TITLE, formatClock, formatCount, SCOPE_TEXT } from './labels';
import { DEFAULT_PERIOD, PERIODS, type Period, usePeriodParam } from './period';
import { type DashboardView, useRoleDashboard } from './useRoleDashboard';

export interface RoleDashboardBodyProps {
  view: DashboardView;
  onReload: () => void;
  period?: Period;
  onPeriodChange?: (next: Period) => void;
  permissions?: readonly string[];
}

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
  if (error.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message={FAILURE_TEXT.forbidden}
        correlationId={error.correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
        onRetry={onReload}
      />
    );
  }
  return (
    <section
      role="alert"
      data-testid={`role-dashboard-error-${error.kind}`}
      className="modern-card console-card-pad space-y-3"
    >
      <h2 className="console-card-title text-(--text-primary)">{FAILURE_TITLE[error.kind]}</h2>
      <p className="text-sm text-(--text-secondary)">{FAILURE_TEXT[error.kind]}</p>
      <CorrelationId value={error.correlationId} />
      {error.kind === 'expired' ? (
        <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
          Tải lại trang
        </button>
      ) : (
        <button type="button" className="btn-secondary" onClick={onReload}>
          Thử lại
        </button>
      )}
    </section>
  );
}

/**
 * The four KPI tiles in reading order Đơn → Ngoại lệ → Hoàn; null sections are omitted (D13).
 * Orders do not link: no real source-order list (SCR-ORD-01) exists yet, and `/?view=shipments`
 * is a prototype on mock data, so linking it would fabricate a drill-down.
 */
function tilesOf(
  { data }: RoleDashboardPayload,
  period: Period
): (StatTileProps & { key: string })[] {
  const { orders, exceptions, returns } = data;
  const today = period === 'today';
  const tiles: (StatTileProps & { key: string })[] = [
    {
      key: 'orders',
      label: today ? 'Đơn hôm nay' : 'Đơn 7 ngày',
      icon: Package,
      tone: 'brand',
      value: today ? orders.created_today : orders.created_last_7_days,
      footnote: today
        ? `7 ngày: ${formatCount(orders.created_last_7_days)}`
        : `Hôm nay: ${formatCount(orders.created_today)}`,
      valueTestId: `role-dashboard-orders-${today ? 'created_today' : 'created_last_7_days'}`,
    },
  ];
  if (exceptions) {
    tiles.push(
      {
        key: 'exceptions-open',
        label: 'Ngoại lệ mở',
        icon: AlertTriangle,
        // Tone follows the figure: open cases need work (warn), none is the good state (ok).
        tone: exceptions.open > 0 ? 'warn' : 'ok',
        value: exceptions.open,
        href: '/exceptions',
        footnote: `Mới hôm nay: ${formatCount(exceptions.opened_today)}`,
        valueTestId: 'role-dashboard-exceptions-open',
      },
      {
        key: 'exceptions-overdue',
        label: 'Quá hạn',
        icon: Clock,
        value: exceptions.overdue,
        href: '/exceptions',
        tone: exceptions.overdue > 0 ? 'risk' : exceptions.due_soon > 0 ? 'warn' : 'neutral',
        footnote: `Hạn < 4 giờ: ${formatCount(exceptions.due_soon)}`,
        footnoteTone: exceptions.due_soon > 0 ? 'warn' : 'neutral',
        valueTestId: 'role-dashboard-exceptions-overdue',
      }
    );
  }
  if (returns) {
    tiles.push({
      key: 'returns',
      label: 'Hoàn chờ nhận',
      icon: RotateCcw,
      // Returns waiting to be received are pending work; none waiting stays neutral.
      tone: returns.expected > 0 ? 'warn' : 'neutral',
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

/**
 * Pure SCR-DASH-01 body (D12–D16): one header row, then KPI tiles for the authorized sections
 * only (a null section is omitted, never zero, never a 403). The lookup id shows on errors only.
 */
export function RoleDashboardBody({
  view,
  onReload,
  period = DEFAULT_PERIOD,
  onPeriodChange,
  permissions = [],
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
  const quiet = ready !== null && isQuietDay(ready.data);
  const scope = ready ? SCOPE_TEXT[ready.data.scope] : null;

  const header = (
    <PageHeader
      title="Tổng quan"
      icon={LayoutDashboard}
      description="Việc cần theo dõi trong phạm vi bạn được xem."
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
      // On a quiet day the empty state carries the one primary "Tạo đơn".
      actions={canCreateOrder && !quiet ? createOrder : undefined}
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
  const openExceptions = data.exceptions?.open ?? 0;
  return (
    <div className="console-stack">
      {header}
      <section
        aria-label="Số liệu chính"
        className="console-stack role-dashboard-figures"
        data-testid="role-dashboard-ready"
      >
        <div className={`grid grid-cols-2 gap-3 lg:grid-cols-4 ${firstLoad ? 'kpi-intro' : ''}`}>
          {tilesOf(view.dashboard, period).map(({ key, ...tile }, index) => (
            <StatTile key={key} {...tile} index={index} testId={`role-dashboard-tile-${key}`} />
          ))}
        </div>
        {quiet ? (
          <EmptyState
            icon={ListChecks}
            title="Chưa có việc cần xử lý"
            description={
              hasSetupSteps
                ? 'Chọn một bước để bắt đầu vận hành cửa hàng.'
                : 'Tải lại để kiểm tra số liệu mới trong phạm vi của bạn.'
            }
            testId="role-dashboard-empty"
          >
            {hasSetupSteps ? (
              <ul aria-label="Các bước bắt đầu" className="console-setup">
                {canConnectCarrier && (
                  <li>
                    <Link href="/settings/carriers" className="btn-secondary">
                      <Truck size={16} aria-hidden="true" />
                      Kết nối hãng vận chuyển
                    </Link>
                  </li>
                )}
                {canCreateOrder && (
                  <>
                    <li>{createOrder}</li>
                    <li>
                      <Link href="/orders/source-imports" className="btn-secondary">
                        <FileSpreadsheet size={16} aria-hidden="true" />
                        Nhập Excel
                      </Link>
                    </li>
                  </>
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
            ) : (
              <button type="button" className="btn-primary" onClick={reload}>
                Tải lại số liệu
              </button>
            )}
          </EmptyState>
        ) : (
          openExceptions > 0 && (
            <div className="flex justify-end">
              <Link
                href="/exceptions"
                className="btn-primary"
                data-testid="role-dashboard-exceptions-drill-down"
              >
                Xử lý ngoại lệ
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </Link>
            </div>
          )
        )}
      </section>
    </div>
  );
}

/** Stateful SCR-DASH-01 panel bound to one session token (mount with `key={token}`). */
export function RoleDashboardPanel({ token, onExpired }: { token: string; onExpired: () => void }) {
  const { view, reload } = useRoleDashboard(token, onExpired);
  const [period, setPeriod] = usePeriodParam();
  const permissions = useContext(ShellPermissions) ?? [];
  return (
    <RoleDashboardBody
      view={view}
      onReload={reload}
      period={period}
      onPeriodChange={setPeriod}
      permissions={permissions}
    />
  );
}
