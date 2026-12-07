'use client';

import React, { useId } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Package,
  RefreshCw,
  RotateCcw,
  type LucideIcon,
} from 'lucide-react';
import {
  CorrelationId,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { formatDateTime } from '../shipment-drafts/date-time';
import { isQuietDay, type RoleDashboardError } from './api';
import { FAILURE_TEXT, FAILURE_TITLE, formatCount, formatDate, SCOPE_TEXT } from './labels';
import { type DashboardView, useRoleDashboard } from './useRoleDashboard';

export interface RoleDashboardBodyProps {
  view: DashboardView;
  onReload: () => void;
}

interface Metric {
  key: string;
  label: string;
  value: number;
  hint?: string;
  /** A status badge shown only when the figure is above zero; always carries its own text. */
  alert?: { text: string; className: string };
}

function MetricSection({
  id,
  icon: Icon,
  title,
  description,
  metrics,
  drillDown,
}: {
  id: string;
  icon: LucideIcon;
  title: string;
  description: string;
  metrics: Metric[];
  drillDown?: { href: string; label: string; note: string };
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="modern-card flex flex-col gap-4 p-5"
      data-testid={`role-dashboard-section-${id}`}
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-(--primary)" />
          <h2 id={headingId} className="text-base font-semibold text-(--text-primary)">
            {title}
          </h2>
        </div>
        <p className="text-sm text-(--text-secondary)">{description}</p>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        {metrics.map((metric) => (
          <div key={metric.key} className="border-t border-(--border-subtle) pt-3">
            <dt className="text-xs font-semibold text-(--text-secondary)">{metric.label}</dt>
            <dd className="mt-1 space-y-1">
              <div
                className="text-2xl font-bold text-(--text-primary) tabular-nums"
                data-testid={`role-dashboard-${id}-${metric.key}`}
              >
                {formatCount(metric.value)}
              </div>
              {metric.hint && <p className="text-xs text-(--text-muted)">{metric.hint}</p>}
              {metric.alert && metric.value > 0 && (
                <span className={metric.alert.className}>{metric.alert.text}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {drillDown && (
        <div className="mt-auto space-y-2 border-t border-(--border-subtle) pt-3">
          <p className="text-xs text-(--text-secondary)">{drillDown.note}</p>
          <Link
            href={drillDown.href}
            className="btn-secondary min-h-10"
            data-testid={`role-dashboard-${id}-drill-down`}
          >
            <span>{drillDown.label}</span>
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </div>
      )}
    </section>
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
      className="modern-card space-y-3 p-5"
    >
      <h2 className="font-semibold text-(--text-primary)">{FAILURE_TITLE[error.kind]}</h2>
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

function sectionGridClass(sectionCount: number): string {
  if (sectionCount === 1) return 'grid grid-cols-1 gap-4 md:max-w-xl';
  if (sectionCount === 2) return 'grid grid-cols-1 gap-4 md:grid-cols-2';
  return 'grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3';
}

/**
 * Pure SCR-DASH-01 body (D12–D16): renders only the authorized sections carried by the response.
 * A null section is omitted (never zero, never a 403), and only existing screens are linked as
 * drill-downs (`/exceptions` for open exception cases).
 */
export function RoleDashboardBody({ view, onReload }: RoleDashboardBodyProps) {
  if (view.phase === 'loading') {
    return <LoadingPanel label="Đang tải số liệu tổng quan hôm nay" />;
  }
  if (view.phase === 'failed') return <FailurePanel error={view.error} onReload={onReload} />;

  const { data, correlationId, evaluatedAt } = view.dashboard;
  const scope = SCOPE_TEXT[data.scope];
  const sectionCount = 1 + (data.exceptions ? 1 : 0) + (data.returns ? 1 : 0);

  return (
    <section aria-label="Số liệu hôm nay" className="space-y-4" data-testid="role-dashboard-ready">
      <div className="modern-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="font-semibold text-(--text-primary) tabular-nums"
              data-testid="role-dashboard-business-date"
            >
              Ngày làm việc: {formatDate(data.business_date)}
            </span>
            <span className={scope.badgeClass} data-testid="role-dashboard-scope">
              {scope.label}
            </span>
          </div>
          <p className="text-xs text-(--text-secondary)">{scope.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span
            className="text-xs text-(--text-secondary) tabular-nums"
            data-testid="role-dashboard-evaluated-at"
          >
            Cập nhật lúc: {formatDateTime(evaluatedAt) ?? evaluatedAt} (
            {data.time_zone === 'Asia/Ho_Chi_Minh' ? 'Giờ Việt Nam' : data.time_zone})
          </span>
          <button
            type="button"
            className="btn-secondary min-h-10"
            onClick={onReload}
            data-testid="role-dashboard-reload"
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            <span>Tải lại</span>
          </button>
        </div>
      </div>

      {isQuietDay(data) && (
        <div role="status" className="modern-card space-y-1 p-4" data-testid="role-dashboard-empty">
          <p className="font-semibold text-(--text-primary)">
            Chưa có việc mới trong phạm vi của bạn
          </p>
          <p className="text-sm text-(--text-secondary)">
            Không có đơn nguồn nào được tạo trong 7 ngày gần nhất
            {data.exceptions ? ', không có ngoại lệ đang mở' : ''}
            {data.returns ? ', không có hàng hoàn đang chờ' : ''}. Số liệu sẽ tăng khi đơn được tạo
            hoặc đồng bộ; bấm &ldquo;Tải lại&rdquo; để cập nhật.
          </p>
        </div>
      )}

      <div className={sectionGridClass(sectionCount)}>
        <MetricSection
          id="orders"
          icon={Package}
          title="Đơn nguồn mới"
          description="Đơn tạo mới, tính từ 00:00 giờ Việt Nam đến lúc cập nhật."
          metrics={[
            { key: 'created_today', label: 'Tạo hôm nay', value: data.orders.created_today },
            {
              key: 'created_last_7_days',
              label: '7 ngày gần nhất',
              value: data.orders.created_last_7_days,
              hint: 'Gồm cả hôm nay',
            },
          ]}
        />
        {data.exceptions && (
          <MetricSection
            id="exceptions"
            icon={AlertTriangle}
            title="Ngoại lệ giao hàng"
            description="Ca ngoại lệ chưa kết thúc, như hộp việc ngoại lệ liệt kê."
            metrics={[
              { key: 'open', label: 'Đang mở', value: data.exceptions.open },
              {
                key: 'overdue',
                label: 'Quá hạn xử lý',
                value: data.exceptions.overdue,
                alert: { text: 'Cần xử lý ngay', className: 'badge-risk' },
              },
              {
                key: 'due_soon',
                label: 'Đến hạn trong 4 giờ',
                value: data.exceptions.due_soon,
                alert: { text: 'Sắp đến hạn', className: 'badge-warn' },
              },
              {
                key: 'opened_today',
                label: 'Phát sinh hôm nay',
                value: data.exceptions.opened_today,
              },
            ]}
            drillDown={{
              href: '/exceptions',
              label: 'Mở hộp việc ngoại lệ',
              note: 'Hộp việc liệt kê các ca đang mở, hạn xử lý gần nhất ở trên cùng.',
            }}
          />
        )}
        {data.returns && (
          <MetricSection
            id="returns"
            icon={RotateCcw}
            title="Hàng hoàn"
            description="Vận đơn đang hoàn hoặc đã hoàn về kho."
            metrics={[
              {
                key: 'expected',
                label: 'Đang chờ nhận',
                value: data.returns.expected,
                hint: 'Chưa ghi nhận nhận hàng',
              },
              {
                key: 'received_today',
                label: 'Đã nhận hôm nay',
                value: data.returns.received_today,
              },
            ]}
          />
        )}
      </div>
      <CorrelationId value={correlationId} />
    </section>
  );
}

/** Stateful SCR-DASH-01 panel bound to one session token (mount with `key={token}`). */
export function RoleDashboardPanel({ token, onExpired }: { token: string; onExpired: () => void }) {
  const { view, reload } = useRoleDashboard(token, onExpired);
  return <RoleDashboardBody view={view} onReload={reload} />;
}
