'use client';

import React, { useId } from 'react';
import Link from 'next/link';
import { ArrowRight, RefreshCw } from 'lucide-react';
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
  title,
  metrics,
  drillDown,
}: {
  id: string;
  title: string;
  metrics: Metric[];
  drillDown?: { href: string; label: string; hasOpenCases: boolean };
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={drillDown ? 'modern-card space-y-4 p-4 sm:p-6' : 'min-w-0 space-y-3'}
      data-testid={`role-dashboard-section-${id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={headingId} className="text-lg font-semibold text-(--text-primary)">
          {title}
        </h2>
        {drillDown && (
          <Link
            href={drillDown.href}
            className={drillDown.hasOpenCases ? 'btn-primary' : 'btn-secondary'}
            data-testid={`role-dashboard-${id}-drill-down`}
          >
            {drillDown.label}
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        )}
      </div>
      <dl
        className={`grid grid-cols-2 gap-x-4 gap-y-5 border-t border-(--border-subtle) pt-3 ${drillDown ? 'lg:grid-cols-4' : ''}`}
      >
        {metrics.map((metric) => (
          <div key={metric.key} className="min-w-0">
            <dt className="text-sm text-(--text-secondary)">{metric.label}</dt>
            <dd className="mt-1 space-y-1">
              <div
                className={`break-words font-semibold tabular-nums text-(--text-primary) ${metric.alert && metric.value > 0 ? 'text-3xl' : 'text-2xl'}`}
                data-testid={`role-dashboard-${id}-${metric.key}`}
              >
                {formatCount(metric.value)}
              </div>
              {metric.hint && <p className="text-xs text-(--text-secondary)">{metric.hint}</p>}
              {metric.alert && metric.value > 0 && (
                <span className={metric.alert.className}>{metric.alert.text}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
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

  return (
    <section aria-label="Số liệu hôm nay" className="space-y-4" data-testid="role-dashboard-ready">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-sm">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className="font-semibold text-(--text-primary) tabular-nums"
              data-testid="role-dashboard-business-date"
            >
              Ngày làm việc: {formatDate(data.business_date)}
            </span>
            <span className="text-sm text-(--text-secondary)" data-testid="role-dashboard-scope">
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
            className="btn-secondary"
            onClick={onReload}
            data-testid="role-dashboard-reload"
          >
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Tải lại</span>
          </button>
        </div>
      </div>

      {isQuietDay(data) && (
        <div
          role="status"
          className="space-y-1 border-l-2 border-(--border-strong) bg-(--bg-card) px-4 py-3"
          data-testid="role-dashboard-empty"
        >
          <p className="text-sm font-semibold text-(--text-primary)">
            Chưa có việc mới trong phạm vi của bạn
          </p>
          <p className="text-sm text-(--text-secondary)">
            Chưa có đơn hàng mới trong 7 ngày gần nhất
            {data.exceptions ? ', không có ngoại lệ đang mở' : ''}
            {data.returns ? ', không có hàng hoàn đang chờ' : ''}. Bấm &ldquo;Tải lại&rdquo; để kiểm
            tra số liệu mới.
          </p>
        </div>
      )}

      {data.exceptions && (
        <MetricSection
          id="exceptions"
          title="Ngoại lệ giao hàng"
          metrics={[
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
            { key: 'open', label: 'Đang mở', value: data.exceptions.open },
            {
              key: 'opened_today',
              label: 'Phát sinh hôm nay',
              value: data.exceptions.opened_today,
            },
          ]}
          drillDown={{
            href: '/exceptions',
            label: 'Mở hộp việc ngoại lệ',
            hasOpenCases: data.exceptions.open > 0,
          }}
        />
      )}
      <div className={data.returns ? 'grid gap-6 md:grid-cols-2' : 'md:max-w-xl'}>
        {data.returns && (
          <MetricSection
            id="returns"
            title="Hàng hoàn"
            metrics={[
              {
                key: 'expected',
                label: 'Đang chờ nhận',
                value: data.returns.expected,
                hint: 'Chưa ghi nhận nhập kho',
              },
              {
                key: 'received_today',
                label: 'Đã nhận hôm nay',
                value: data.returns.received_today,
              },
            ]}
          />
        )}
        <MetricSection
          id="orders"
          title="Đơn hàng mới"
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
