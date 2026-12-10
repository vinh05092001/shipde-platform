'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ClipboardList, Clock, RefreshCw, ShieldCheck } from 'lucide-react';
import { LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import {
  EXCEPTION_TYPE_LABELS,
  formatDurationSeconds,
  formatRescueRate,
  loadExceptionOutcomes,
  PERIOD_PRESETS,
  type DecodedExceptionOutcomes,
  type OutcomePeriodPreset,
} from './exception-outcomes-api';

const countFmt = new Intl.NumberFormat('vi-VN');
const dateTimeFmt = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function formatInstant(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateTimeFmt.format(date);
}

const BREAKDOWN_COLUMNS = [
  'Tổng ca',
  'Đang mở',
  'Xử lý thành công',
  'Hoàn hàng',
  'Chưa giải quyết',
  'Tỷ lệ thành công',
  'Thời gian TB',
] as const;

function MetricsContent({ result }: { result: DecodedExceptionOutcomes }) {
  const { metrics, evaluatedAt } = result;
  const { totals, by_type: byType, window: win } = metrics;
  const windowText = `Khoảng thống kê: ${formatInstant(win.from)} – ${formatInstant(win.to)} · Cập nhật: ${formatInstant(evaluatedAt)}`;

  return (
    <div className="space-y-4">
      <p
        className="clamp-2 text-xs tabular-nums text-(--text-secondary)"
        title={windowText}
        data-testid="outcomes-window"
      >
        {windowText}
      </p>

      {totals.cases === 0 && (
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="filtered"
            testId="outcomes-empty"
            title="Chưa có ca ngoại lệ trong khoảng thời gian này"
            description="Các chỉ số bên dưới phản ánh phạm vi chi nhánh và kho bạn được cấp quyền."
            action={
              <Link href="/exceptions" className="btn-secondary">
                Mở hộp việc ngoại lệ
              </Link>
            }
          />
        </SectionCard>
      )}

      <section aria-labelledby="outcomes-kpi-heading" className="space-y-3">
        <h2 id="outcomes-kpi-heading" className="console-card-title text-(--text-primary)">
          Tổng quan hiệu quả xử lý đơn lỗi
        </h2>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label="Tỷ lệ xử lý thành công"
            value={formatRescueRate(totals.rescue_rate_bps)}
            valueTestId="kpi-rescue-rate"
            tone={totals.rescue_rate_bps ? 'ok' : 'neutral'}
            icon={CheckCircle2}
            hint={`${countFmt.format(totals.rescued)} / ${countFmt.format(totals.resolved)} ca đã chốt kết quả`}
          />
          <StatCard
            label="Đơn hoàn đã ngăn chặn"
            value={countFmt.format(totals.prevented_returns)}
            valueTestId="kpi-prevented-returns"
            tone={totals.prevented_returns ? 'ok' : 'neutral'}
            icon={ShieldCheck}
            hint="Ca giao thất bại đã xử lý thành công"
          />
          <StatCard
            label="Thời gian xử lý trung bình"
            value={formatDurationSeconds(totals.avg_seconds_to_outcome)}
            valueTestId="kpi-avg-duration"
            tone={totals.avg_seconds_to_outcome ? 'info' : 'neutral'}
            icon={Clock}
            hint="Tính từ lúc tạo ca đến khi có kết quả cuối"
          />
          <StatCard
            label="Tổng số ca ngoại lệ"
            value={countFmt.format(totals.cases)}
            valueTestId="kpi-total-cases"
            tone={
              totals.cases === 0 ? 'neutral' : totals.open || totals.unresolved ? 'warn' : 'info'
            }
            icon={ClipboardList}
            hint={`Đang xử lý: ${countFmt.format(totals.open)} · Hoàn hàng: ${countFmt.format(totals.returned)} · Chưa giải quyết: ${countFmt.format(totals.unresolved)}`}
          />
        </div>
      </section>

      <SectionCard title="Chi tiết theo loại ngoại lệ">
        <div
          role="region"
          aria-label="Bảng chi tiết theo loại ngoại lệ"
          tabIndex={0}
          data-testid="outcomes-by-type-scroll"
          className="min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
        >
          <table role="table" className="block w-full text-sm xl:table xl:table-fixed">
            <caption className="sr-only">Chi tiết theo loại ngoại lệ</caption>
            <thead role="rowgroup" className="max-xl:sr-only">
              <tr role="row" className="text-xs text-(--text-secondary)">
                <th role="columnheader" scope="col" className="px-3 py-2 text-left font-medium">
                  Loại ngoại lệ
                </th>
                {BREAKDOWN_COLUMNS.map((label) => (
                  <th
                    key={label}
                    role="columnheader"
                    scope="col"
                    className="px-3 py-2 text-right font-medium"
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody role="rowgroup" className="block space-y-3 xl:table-row-group xl:space-y-0">
              {byType.map((row) => {
                const type = EXCEPTION_TYPE_LABELS[row.exception_type];
                const values = [
                  countFmt.format(row.cases),
                  countFmt.format(row.open),
                  countFmt.format(row.rescued),
                  countFmt.format(row.returned),
                  countFmt.format(row.unresolved),
                  formatRescueRate(row.rescue_rate_bps),
                  formatDurationSeconds(row.avg_seconds_to_outcome),
                ];
                return (
                  <tr
                    key={row.exception_type}
                    role="row"
                    className="block rounded-lg border border-(--border-subtle) xl:table-row xl:rounded-none xl:border-x-0 xl:border-b-0"
                  >
                    <th
                      role="rowheader"
                      scope="row"
                      className="px-3 py-2 text-left font-semibold text-(--text-primary) max-xl:block"
                    >
                      <span className="clamp-2" title={type}>
                        {type}
                      </span>
                    </th>
                    {BREAKDOWN_COLUMNS.map((label, index) => (
                      <td
                        key={label}
                        role="cell"
                        className={`px-3 py-2 text-right tabular-nums max-xl:grid max-xl:grid-cols-2 max-xl:gap-2 ${index === 2 && row.rescued > 0 ? 'font-semibold text-(--status-ok-text)' : ''}`}
                      >
                        <span
                          aria-hidden="true"
                          className="text-left text-xs text-(--text-secondary) xl:hidden"
                        >
                          {label}
                        </span>
                        <span className="block min-w-0 truncate" title={values[index]}>
                          {values[index]}
                        </span>
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </SectionCard>
    </div>
  );
}

function SupportReference({ reference }: { reference: string }) {
  return (
    <>
      Mã tra cứu: <code className="break-all">{reference}</code>
    </>
  );
}

export function ExceptionOutcomesPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [preset, setPreset] = useState<OutcomePeriodPreset>('default');
  const [attempt, setAttempt] = useState(0);
  const query = useMemo(() => ({ preset, attempt }), [preset, attempt]);

  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    loadExceptionOutcomes,
    onSessionInvalid
  );

  return (
    <div className="space-y-4">
      <FilterBar
        label="Lọc báo cáo theo thời gian"
        idPrefix="outcomes-period"
        fields={[]}
        onChange={() => {}}
        onClear={() => setPreset('default')}
        trailing={
          <button
            type="button"
            className="btn-secondary"
            disabled={loading}
            onClick={() => setAttempt((current) => current + 1)}
          >
            <RefreshCw aria-hidden="true" size={16} />
            Làm mới
          </button>
        }
      >
        <div
          role="group"
          aria-label="Chọn khoảng thời gian thống kê"
          className="flex min-w-0 flex-wrap gap-2"
        >
          {PERIOD_PRESETS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={preset === option.value}
              className="btn-secondary aria-pressed:border-(--primary-border) aria-pressed:bg-(--primary-subtle) aria-pressed:text-(--primary)"
              onClick={() => setPreset(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </FilterBar>

      {loading && <LoadingPanel label="Đang tải báo cáo hiệu quả cứu đơn…" />}
      {!loading && data && <MetricsContent result={data} />}
      {!loading && !data && failure && failure.error.kind === 'forbidden' && (
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="forbidden"
            testId="state-forbidden"
            title="Bạn không có quyền xem nội dung này (403)"
            description="Vai trò của bạn chưa được cấp quyền xem báo cáo hiệu quả xử lý ngoại lệ."
            details={
              failure.correlationId && <SupportReference reference={failure.correlationId} />
            }
            action={
              <Link href="/" className="btn-secondary">
                Về bảng điều khiển
              </Link>
            }
          />
        </SectionCard>
      )}
      {!loading && !data && failure && failure.error.kind !== 'forbidden' && (
        <SectionCard>
          <EmptyState
            variant="plain"
            kind="error"
            testId="state-error"
            title="Chưa tải được báo cáo hiệu quả cứu đơn"
            description={
              failure.error.kind === 'validation'
                ? 'Khoảng thời gian quá rộng hoặc không hợp lệ. Hãy chọn khoảng ngắn hơn (tối đa 92 ngày).'
                : 'Hãy thử tải lại báo cáo.'
            }
            details={
              failure.correlationId && <SupportReference reference={failure.correlationId} />
            }
            action={
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setAttempt((current) => current + 1)}
              >
                Thử lại
              </button>
            }
          />
        </SectionCard>
      )}
    </div>
  );
}
