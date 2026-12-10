'use client';

import React from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowRight,
  Banknote,
  CircleCheck,
  Clock,
  ListTodo,
  PackageOpen,
  RefreshCw,
  RotateCcw,
  ChartColumn,
  Siren,
  Truck,
} from 'lucide-react';
import type { ShipmentListItem } from '@shipde/contracts';
import { SectionCard } from '@/components/ui/SectionCard';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatusBadge, shipmentStatusTone } from '@/components/ui/StatusBadge';
import { CARRIER_LABEL, STATUS_LABEL } from '@/features/tracking/labels';
import { formatVietnamTime } from '@/features/tracking/timestamp';
import { formatCount } from './labels';
import { type ChartDay, maskRecipient, type TodoItem, type TodoKey, type TodoTone } from './todo';
import type { Extra } from './useDashboardExtras';

const TODO_TONE: Record<TodoTone, string> = {
  risk: 'bg-(--status-risk-bg) text-(--status-risk-text) border-(--status-risk-border)',
  warn: 'bg-(--status-warn-bg) text-(--status-warn-text) border-(--status-warn-border)',
  info: 'bg-(--status-info-bg) text-(--status-info-text) border-(--status-info-border)',
};
const TODO_ICON: Record<TodoKey, LucideIcon> = {
  overdue: Siren,
  'due-soon': Clock,
  pickups: Truck,
  cod: Banknote,
  returns: RotateCcw,
};
const TODO_TONE_TEXT: Record<TodoTone, string> = {
  risk: 'Rủi ro',
  warn: 'Cần chú ý',
  info: 'Thông tin',
};

function TodoRow({ item }: { item: TodoItem }) {
  const Icon = TODO_ICON[item.key];
  return (
    <li
      className="flex items-center gap-3 px-4 py-3"
      data-testid={`role-dashboard-todo-${item.key}`}
    >
      <span
        className={`flex h-9 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg border px-2 font-semibold tabular-nums ${TODO_TONE[item.tone]}`}
        data-tone={item.tone}
        title={item.countFull}
      >
        <Icon aria-hidden="true" size={14} />
        <span className="sr-only">
          {TODO_TONE_TEXT[item.tone]}: {item.countFull}
        </span>
        <span aria-hidden="true">{item.count}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 font-medium text-(--text-primary)" title={item.title}>
          {item.title}
        </span>
        <span
          className="block truncate text-meta text-(--text-muted)"
          title={item.hint ?? item.detail}
        >
          {item.detail}
        </span>
      </span>
      <Link
        href={item.href}
        className="btn-secondary inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 whitespace-nowrap sm:px-3"
        aria-label={`${item.action}: ${item.title}`}
      >
        {item.action}
      </Link>
    </li>
  );
}

export interface TodoCardProps {
  items: TodoItem[];
  /** A permitted companion read is still in flight. */
  loading: boolean;
  /** Names of permitted companion reads that failed, for one retry line. */
  failed: string[];
  onRetry: () => void;
  /** The quiet-day setup steps, shown instead of "Không có việc gấp" on a new shop. */
  setup?: React.ReactNode;
  className?: string;
}

/** D23 "Việc cần làm ngay": most urgent first; a green all-clear when nothing is waiting. */
export function TodoCard({
  items,
  loading,
  failed,
  onRetry,
  setup,
  className = '',
}: TodoCardProps) {
  return (
    <SectionCard
      title="Việc cần làm ngay"
      icon={ListTodo}
      description="Gấp nhất ở trên cùng"
      flush
      className={`flex flex-col ${className}`}
      testId="role-dashboard-todo"
    >
      {items.length > 0 && (
        <ul className="divide-y divide-(--border-subtle)" aria-label="Việc cần làm">
          {items.map((item) => (
            <TodoRow key={item.key} item={item} />
          ))}
        </ul>
      )}
      {loading && (
        <div role="status" aria-busy="true" className="space-y-2 px-4 py-3">
          <span className="sr-only">Đang tải thêm việc cần làm</span>
          <Skeleton className="h-9" />
        </div>
      )}
      {items.length === 0 && !loading && (setup ?? <AllClear />)}
      {failed.length > 0 && (
        <p
          className="flex flex-wrap items-center gap-2 border-t border-(--border-subtle) px-4 py-2 text-meta text-(--text-muted)"
          data-testid="role-dashboard-todo-failed"
        >
          Chưa tải được {failed.join(', ')}.
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1 font-medium text-(--primary) hover:underline"
          >
            <RefreshCw aria-hidden="true" size={12} />
            Thử lại
          </button>
        </p>
      )}
    </SectionCard>
  );
}

function AllClear() {
  return (
    <div
      role="status"
      className="flex flex-1 items-center gap-3 px-4 py-6"
      data-testid="role-dashboard-todo-clear"
    >
      <span
        aria-hidden="true"
        className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-(--status-ok-bg) text-(--status-ok-text)"
      >
        <CircleCheck size={20} />
      </span>
      <span>
        <span className="block font-semibold text-(--status-ok-text)">Không có việc gấp</span>
        <span className="block text-meta text-(--text-muted)">
          Mọi việc trong phạm vi của bạn đã được xử lý.
        </span>
      </span>
    </div>
  );
}

/**
 * D24 "Đơn 7 ngày qua": one series, so no legend. Today is the brand orange, the other days teal;
 * each bar names its day and count on hover and to assistive tech, and a hidden table carries the
 * figures. Only today's bar is labelled directly.
 */
export function OrdersChart({ days, className }: { days: ChartDay[]; className?: string }) {
  const total = days.reduce((sum, d) => sum + d.count, 0);
  const max = Math.max(...days.map((d) => d.count), 1);
  return (
    <SectionCard
      title="Đơn 7 ngày qua"
      icon={ChartColumn}
      className={className}
      actions={
        <span
          className="text-meta text-(--text-muted) tabular-nums"
          data-testid="role-dashboard-chart-total"
        >
          Tổng {formatCount(total)}
        </span>
      }
      testId="role-dashboard-chart"
    >
      {total === 0 ? (
        <p className="py-10 text-center text-(--text-muted)" role="status">
          Chưa có đơn nào trong 7 ngày qua.
        </p>
      ) : (
        <figure className="m-0">
          <div
            aria-hidden="true"
            className="flex h-56 items-end gap-1.5 border-b border-(--border-strong) sm:gap-2.5"
          >
            {days.map((d) => (
              <div
                key={d.date}
                className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end"
                title={`${d.label} ${d.dayMonth}: ${formatCount(d.count)} đơn`}
                data-testid={`role-dashboard-bar-${d.date}`}
                data-today={d.today ? 'true' : undefined}
              >
                <span
                  className={`mb-1 max-w-full truncate text-meta font-semibold tabular-nums ${d.today ? 'text-(--text-primary)' : 'text-(--text-secondary) opacity-0 transition-opacity duration-(--motion-fast) group-hover:opacity-100'}`}
                >
                  {formatCount(d.count)}
                </span>
                <span
                  className={`w-full max-w-12 rounded-t ${d.today ? 'bg-(--brand-500)' : 'bg-teal-600 group-hover:bg-teal-700'} ${d.count === 0 ? 'opacity-40' : ''}`}
                  style={{ height: d.count === 0 ? 2 : `${Math.max((d.count / max) * 100, 3)}%` }}
                />
              </div>
            ))}
          </div>
          <div aria-hidden="true" className="mt-1.5 flex gap-1.5 sm:gap-2.5">
            {days.map((d) => (
              <span
                key={d.date}
                className={`flex-1 text-center text-meta leading-tight ${d.today ? 'font-semibold text-(--primary)' : 'text-(--text-muted)'}`}
              >
                <span className="block whitespace-nowrap">
                  {d.today ? (
                    <>
                      <span className="hidden sm:inline">Hôm nay</span>
                      <span className="sm:hidden">Nay</span>
                    </>
                  ) : (
                    d.label
                  )}
                </span>
                {/* Below 360px seven dates no longer fit; the weekday stays and the table keeps the date. */}
                <span className="block whitespace-nowrap tabular-nums max-[359px]:hidden">
                  {d.dayMonth}
                </span>
              </span>
            ))}
          </div>
          <figcaption className="sr-only">
            <table>
              <caption>Số đơn tạo mỗi ngày trong 7 ngày qua</caption>
              <thead>
                <tr>
                  <th scope="col">Ngày</th>
                  <th scope="col">Số đơn</th>
                </tr>
              </thead>
              <tbody>
                {days.map((d) => (
                  <tr key={d.date}>
                    <th scope="row">
                      {d.today ? `Hôm nay ${d.dayMonth}` : `${d.label} ${d.dayMonth}`}
                    </th>
                    <td>{formatCount(d.count)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </figcaption>
        </figure>
      )}
    </SectionCard>
  );
}

const CARRIER_SHORT: Record<ShipmentListItem['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'VTP',
  JT: 'J&T',
};

function CarrierChip({ code }: { code: ShipmentListItem['carrier_code'] }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap"
      title={CARRIER_LABEL[code]}
    >
      <span
        aria-hidden="true"
        className="grid h-5 min-w-9 place-items-center rounded-md border border-(--border-card) bg-(--bg-subtle) px-1 font-mono text-xs font-semibold text-(--text-secondary)"
      >
        {CARRIER_SHORT[code]}
      </span>
      {CARRIER_LABEL[code]}
    </span>
  );
}

/** `HH:mm dd/MM` in Vietnam time; the year shows only in the tooltip. */
function createdAt(iso: string) {
  const full = formatVietnamTime(iso);
  return { short: full.slice(0, 11), full };
}

const vnd = (n: number) => `${formatCount(n)} ₫`;

/** D22 "Vận đơn mới nhất": the five newest shipments; a table on desktop, cards on a phone. */
export function LatestShipments({
  state,
  onRetry,
}: {
  state: Extra<ShipmentListItem[]>;
  onRetry: () => void;
}) {
  if (state.phase === 'off') return null;
  const seeAll = (
    <Link
      href="/shipments"
      className="inline-flex items-center gap-1 text-sm font-semibold text-(--primary) hover:underline"
      data-testid="role-dashboard-shipments-all"
    >
      Xem tất cả
      <ArrowRight aria-hidden="true" size={14} />
    </Link>
  );
  return (
    <SectionCard
      title="Vận đơn mới nhất"
      icon={PackageOpen}
      actions={seeAll}
      flush
      testId="role-dashboard-shipments"
    >
      {state.phase === 'loading' && (
        <div role="status" aria-busy="true" className="space-y-2 p-4">
          <span className="sr-only">Đang tải vận đơn mới nhất</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-8" />
          ))}
        </div>
      )}
      {state.phase === 'failed' && (
        <p className="flex flex-wrap items-center gap-2 p-4 text-(--text-muted)" role="alert">
          Chưa tải được vận đơn mới nhất.
          <button
            type="button"
            className="inline-flex items-center gap-1 font-medium text-(--primary) hover:underline"
            onClick={onRetry}
          >
            <RefreshCw aria-hidden="true" size={12} />
            Thử lại
          </button>
        </p>
      )}
      {state.phase === 'ready' && state.value.length === 0 && (
        <p className="p-6 text-center text-(--text-muted)" role="status">
          Chưa có vận đơn nào trong phạm vi của bạn.
        </p>
      )}
      {state.phase === 'ready' && state.value.length > 0 && (
        <>
          <table className="hidden w-full text-sm md:table">
            <thead>
              <tr className="bg-(--bg-stripe) text-left text-meta text-(--text-muted)">
                <th scope="col" className="px-4 py-2.5 font-semibold">
                  Mã vận đơn
                </th>
                <th scope="col" className="px-4 py-2.5 font-semibold">
                  Hãng
                </th>
                <th scope="col" className="px-4 py-2.5 font-semibold">
                  Trạng thái
                </th>
                <th scope="col" className="px-4 py-2.5 font-semibold">
                  Người nhận
                </th>
                <th scope="col" className="px-4 py-2.5 text-right font-semibold">
                  COD
                </th>
                <th scope="col" className="px-4 py-2.5 font-semibold">
                  Tạo lúc
                </th>
              </tr>
            </thead>
            <tbody>
              {state.value.map((item) => {
                const at = createdAt(item.created_at);
                return (
                  <tr
                    key={item.id}
                    className="border-t border-(--border-subtle) hover:bg-(--bg-stripe)"
                    data-testid={`role-dashboard-shipment-${item.id}`}
                  >
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <Link
                        href={`/tracking/${encodeURIComponent(item.tracking_code)}`}
                        className="font-mono text-(--primary) hover:underline"
                      >
                        {item.tracking_code}
                      </Link>
                    </td>
                    <td className="px-4 py-2.5">
                      <CarrierChip code={item.carrier_code} />
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge
                        status={item.status}
                        tone={shipmentStatusTone(item.status)}
                        label={STATUS_LABEL[item.status]}
                      />
                    </td>
                    <td className="max-w-48 truncate px-4 py-2.5">
                      {maskRecipient(item.recipient_name)}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">
                      {vnd(item.cod_amount)}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap tabular-nums" title={at.full}>
                      <time dateTime={item.created_at}>{at.short}</time>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <ul className="divide-y divide-(--border-subtle) md:hidden" aria-label="Vận đơn mới nhất">
            {state.value.map((item) => {
              const at = createdAt(item.created_at);
              return (
                <li key={item.id} className="space-y-1.5 px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <Link
                      href={`/tracking/${encodeURIComponent(item.tracking_code)}`}
                      className="truncate font-mono text-(--primary) hover:underline"
                    >
                      {item.tracking_code}
                    </Link>
                    <StatusBadge
                      status={item.status}
                      tone={shipmentStatusTone(item.status)}
                      label={STATUS_LABEL[item.status]}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-meta text-(--text-secondary)">
                    <CarrierChip code={item.carrier_code} />
                    <span className="tabular-nums">COD {vnd(item.cod_amount)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-meta text-(--text-muted)">
                    <span className="truncate">{maskRecipient(item.recipient_name)}</span>
                    <time dateTime={item.created_at} className="tabular-nums" title={at.full}>
                      {at.short}
                    </time>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </SectionCard>
  );
}
