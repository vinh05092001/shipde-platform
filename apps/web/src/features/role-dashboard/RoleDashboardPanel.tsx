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

interface SectionTone {
  bar: string;
  iconBox: string;
  valueText: string;
}

const SECTION_TONES: Record<string, SectionTone> = {
  orders: {
    bar: 'bg-blue-500',
    iconBox: 'bg-blue-50 text-blue-600 border-blue-100',
    valueText: 'text-slate-900',
  },
  exceptions: {
    bar: 'bg-amber-500',
    iconBox: 'bg-amber-50 text-amber-600 border-amber-100',
    valueText: 'text-amber-700',
  },
  returns: {
    bar: 'bg-emerald-500',
    iconBox: 'bg-emerald-50 text-emerald-600 border-emerald-100',
    valueText: 'text-emerald-700',
  },
};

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
  const tone = SECTION_TONES[id] ?? SECTION_TONES.orders;
  return (
    <section
      aria-labelledby={headingId}
      className="modern-card overflow-hidden flex flex-col"
      data-testid={`role-dashboard-section-${id}`}
    >
      <div className={`h-1.5 w-full ${tone.bar}`} />
      <div className="flex flex-1 flex-col gap-4 p-5">
        <div className="flex items-start gap-3">
          <div
            className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${tone.iconBox}`}
          >
            <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
          </div>
          <div className="space-y-0.5">
            <h2 id={headingId} className="text-base font-bold text-(--text-primary)">
              {title}
            </h2>
            <p className="text-xs text-(--text-secondary)">{description}</p>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-3">
          {metrics.map((metric) => {
            const hasAlert = Boolean(metric.alert && metric.value > 0);
            return (
              <div
                key={metric.key}
                className={`rounded-lg border p-3 ${
                  hasAlert
                    ? 'bg-amber-50/60 border-amber-200/80'
                    : 'bg-slate-50/80 border-slate-200/70'
                }`}
              >
                <dt className="text-xs font-semibold text-(--text-secondary)">{metric.label}</dt>
                <dd className="mt-1 space-y-1">
                  <div
                    className={`text-2xl font-extrabold tabular-nums ${
                      metric.value > 0 ? tone.valueText : 'text-slate-900'
                    }`}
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
            );
          })}
        </dl>
        {drillDown && (
          <div className="mt-auto space-y-2 border-t border-(--border-subtle) pt-3">
            <p className="text-xs text-(--text-secondary)">{drillDown.note}</p>
            <Link
              href={drillDown.href}
              className="btn-secondary h-9 min-h-0 py-0 px-3 text-xs"
              data-testid={`role-dashboard-${id}-drill-down`}
            >
              <span>{drillDown.label}</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          </div>
        )}
      </div>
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
      <div className="rounded-xl bg-slate-900 text-white border border-slate-800 shadow-sm flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className="font-bold text-white tabular-nums"
              data-testid="role-dashboard-business-date"
            >
              Ngày làm việc: {formatDate(data.business_date)}
            </span>
            <span
              className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-orange-500/20 text-orange-200 border border-orange-400/30"
              data-testid="role-dashboard-scope"
            >
              {scope.label}
            </span>
          </div>
          <p className="text-xs text-slate-300">{scope.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span
            className="text-xs text-slate-300 tabular-nums"
            data-testid="role-dashboard-evaluated-at"
          >
            Cập nhật lúc: {formatDateTime(evaluatedAt) ?? evaluatedAt} (
            {data.time_zone === 'Asia/Ho_Chi_Minh' ? 'Giờ Việt Nam' : data.time_zone})
          </span>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-white text-slate-900 hover:bg-slate-100 text-xs font-semibold transition cursor-pointer"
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
          className="rounded-xl bg-sky-50 border border-sky-200 space-y-1 px-5 py-4"
          data-testid="role-dashboard-empty"
        >
          <p className="text-sm font-semibold text-sky-900">
            Chưa có việc mới trong phạm vi của bạn
          </p>
          <p className="text-xs text-sky-800">
            Chưa có đơn hàng mới trong 7 ngày gần nhất
            {data.exceptions ? ', không có ngoại lệ đang mở' : ''}
            {data.returns ? ', không có hàng hoàn đang chờ' : ''}. Số liệu sẽ tự cập nhật khi có đơn
            phát sinh hoặc bấm &ldquo;Tải lại&rdquo;.
          </p>
        </div>
      )}

      <div className={sectionGridClass(sectionCount)}>
        <MetricSection
          id="orders"
          icon={Package}
          title="Đơn hàng mới"
          description="Số đơn mới ghi nhận từ 00:00 hôm nay."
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
            description="Các đơn chậm lấy, giao thất bại hoặc kẹt tuyến đang chờ xử lý."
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
              note: 'Ưu tiên hiển thị các ca sắp đến hạn xử lý trước.',
            }}
          />
        )}
        {data.returns && (
          <MetricSection
            id="returns"
            icon={RotateCcw}
            title="Hàng hoàn"
            description="Vận đơn đang chuyển hoàn hoặc đã nhập lại kho."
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
