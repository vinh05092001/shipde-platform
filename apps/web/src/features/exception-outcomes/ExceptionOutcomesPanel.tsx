'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Clock, RefreshCw, ShieldCheck } from 'lucide-react';
import { ErrorPanel, ForbiddenPanel, LoadingPanel } from '@/components/notifications/StatePanels';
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

function MetricsContent({ result }: { result: DecodedExceptionOutcomes }) {
  const { metrics, evaluatedAt } = result;
  const { totals, by_type: byType, window: win } = metrics;

  return (
    <div className="space-y-6">
      <p className="text-xs text-(--text-secondary) tabular-nums" data-testid="outcomes-window">
        Khoảng thống kê: {formatInstant(win.from)} – {formatInstant(win.to)} · Cập nhật:{' '}
        {formatInstant(evaluatedAt)}
      </p>

      {totals.cases === 0 && (
        <section
          role="status"
          data-testid="outcomes-empty"
          className="rounded-xl bg-sky-50 border border-sky-200 flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5"
        >
          <div className="space-y-1">
            <h2 className="font-semibold text-sky-900">
              Chưa có ca ngoại lệ trong khoảng thời gian này
            </h2>
            <p className="text-sm text-sky-800">
              Các chỉ số bên dưới phản ánh phạm vi chi nhánh và kho bạn được cấp quyền.
            </p>
          </div>
          <Link href="/exceptions" className="btn-secondary shrink-0">
            Mở hộp việc ngoại lệ
          </Link>
        </section>
      )}

      <section aria-labelledby="outcomes-kpi-heading" className="space-y-3">
        <h2 id="outcomes-kpi-heading" className="font-semibold text-slate-900">
          Tổng quan hiệu quả xử lý đơn lỗi
        </h2>
        <dl className="grid gap-4 min-[360px]:grid-cols-2 xl:grid-cols-4">
          <div className="modern-card overflow-hidden min-w-0">
            <div className="h-1.5 w-full bg-emerald-500" />
            <div className="space-y-1.5 p-4">
              <dt className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                <span className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-100 inline-flex items-center justify-center shrink-0">
                  <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                </span>
                <span>Tỷ lệ xử lý thành công</span>
              </dt>
              <dd
                data-testid="kpi-rescue-rate"
                className="break-words text-xl font-bold text-slate-900 tabular-nums sm:text-2xl"
              >
                {formatRescueRate(totals.rescue_rate_bps)}
              </dd>
              <dd className="text-xs text-(--text-secondary) tabular-nums">
                {countFmt.format(totals.rescued)} / {countFmt.format(totals.resolved)} ca đã chốt
                kết quả
              </dd>
            </div>
          </div>

          <div className="modern-card overflow-hidden min-w-0">
            <div className="h-1.5 w-full bg-blue-500" />
            <div className="space-y-1.5 p-4">
              <dt className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                <span className="w-7 h-7 rounded-lg bg-blue-50 text-blue-700 border border-blue-100 inline-flex items-center justify-center shrink-0">
                  <ShieldCheck aria-hidden="true" className="h-4 w-4" />
                </span>
                <span>Đơn hoàn đã ngăn chặn</span>
              </dt>
              <dd
                data-testid="kpi-prevented-returns"
                className="break-words text-xl font-bold text-slate-900 tabular-nums sm:text-2xl"
              >
                {countFmt.format(totals.prevented_returns)}
              </dd>
              <dd className="text-xs text-(--text-secondary)">
                Ca giao thất bại đã xử lý thành công
              </dd>
            </div>
          </div>

          <div className="modern-card overflow-hidden min-w-0">
            <div className="h-1.5 w-full bg-indigo-500" />
            <div className="space-y-1.5 p-4">
              <dt className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                <span className="w-7 h-7 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-100 inline-flex items-center justify-center shrink-0">
                  <Clock aria-hidden="true" className="h-4 w-4" />
                </span>
                <span>Thời gian xử lý trung bình</span>
              </dt>
              <dd
                data-testid="kpi-avg-duration"
                className="break-words text-xl font-bold text-slate-900 tabular-nums sm:text-2xl"
              >
                {formatDurationSeconds(totals.avg_seconds_to_outcome)}
              </dd>
              <dd className="text-xs text-(--text-secondary)">
                Tính từ lúc tạo ca đến khi có kết quả cuối
              </dd>
            </div>
          </div>

          <div className="modern-card overflow-hidden min-w-0">
            <div className="h-1.5 w-full bg-amber-500" />
            <div className="space-y-1.5 p-4">
              <dt className="text-xs font-semibold text-slate-600 pt-1">Tổng số ca ngoại lệ</dt>
              <dd
                data-testid="kpi-total-cases"
                className="break-words text-xl font-bold text-slate-900 tabular-nums sm:text-2xl"
              >
                {countFmt.format(totals.cases)}
              </dd>
              <dd className="text-xs text-(--text-secondary) tabular-nums">
                Đang xử lý: {countFmt.format(totals.open)} · Hoàn hàng:{' '}
                {countFmt.format(totals.returned)} · Chưa giải quyết:{' '}
                {countFmt.format(totals.unresolved)}
              </dd>
            </div>
          </div>
        </dl>
      </section>

      <section aria-labelledby="outcomes-by-type-heading" className="modern-card overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70">
          <h2 id="outcomes-by-type-heading" className="font-semibold text-slate-900">
            Chi tiết theo loại ngoại lệ
          </h2>
        </div>
        <div
          role="region"
          aria-label="Bảng chi tiết theo loại ngoại lệ"
          tabIndex={0}
          data-testid="outcomes-by-type-scroll"
          className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
        >
          <table
            aria-labelledby="outcomes-by-type-heading"
            className="modern-table w-full min-w-max text-sm"
          >
            <thead>
              <tr>
                <th scope="col" className="py-3 px-4 text-left">
                  Loại ngoại lệ
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  Tổng ca
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  Đang mở
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  Xử lý thành công
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  Hoàn hàng
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  Chưa giải quyết
                </th>
                <th scope="col" className="py-3 px-3 text-right">
                  Tỷ lệ thành công
                </th>
                <th scope="col" className="py-3 px-4 text-right">
                  Thời gian TB
                </th>
              </tr>
            </thead>
            <tbody>
              {byType.map((row) => (
                <tr key={row.exception_type}>
                  <th scope="row" className="py-3 px-4 text-left font-medium text-slate-800">
                    {EXCEPTION_TYPE_LABELS[row.exception_type]}
                  </th>
                  <td className="py-3 px-3 text-right tabular-nums">
                    {countFmt.format(row.cases)}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums">{countFmt.format(row.open)}</td>
                  <td className="py-3 px-3 text-right font-semibold tabular-nums text-(--status-ok-text)">
                    {countFmt.format(row.rescued)}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums">
                    {countFmt.format(row.returned)}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums">
                    {countFmt.format(row.unresolved)}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums">
                    {formatRescueRate(row.rescue_rate_bps)}
                  </td>
                  <td className="py-3 px-4 text-right tabular-nums">
                    {formatDurationSeconds(row.avg_seconds_to_outcome)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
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
    <div className="space-y-6">
      <div
        role="group"
        aria-label="Chọn khoảng thời gian thống kê"
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex flex-wrap gap-2">
          {PERIOD_PRESETS.map((option) => {
            const active = preset === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                className={active ? 'btn-primary' : 'btn-secondary'}
                onClick={() => setPreset(option.value)}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="btn-secondary"
          disabled={loading}
          onClick={() => setAttempt((current) => current + 1)}
        >
          <RefreshCw aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
          Làm mới
        </button>
      </div>

      {loading && <LoadingPanel label="Đang tải báo cáo hiệu quả cứu đơn…" />}
      {!loading && data && <MetricsContent result={data} />}
      {!loading && !data && failure && failure.error.kind === 'forbidden' && (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem báo cáo hiệu quả xử lý ngoại lệ."
          correlationId={failure.correlationId}
          links={[{ href: '/', label: 'Về bảng điều khiển' }]}
        />
      )}
      {!loading && !data && failure && failure.error.kind !== 'forbidden' && (
        <ErrorPanel
          title="Chưa tải được báo cáo hiệu quả cứu đơn"
          error={{
            message:
              failure.error.kind === 'validation'
                ? 'Khoảng thời gian quá rộng hoặc không hợp lệ. Hãy chọn khoảng ngắn hơn (tối đa 92 ngày).'
                : 'Hãy thử tải lại báo cáo.',
            correlationId: failure.correlationId,
          }}
          onRetry={() => setAttempt((current) => current + 1)}
        />
      )}
    </div>
  );
}
