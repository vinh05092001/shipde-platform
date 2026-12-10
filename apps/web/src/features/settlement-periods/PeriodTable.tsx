'use client';

import type { SettlementPeriod } from '@shipde/contracts';
import React from 'react';
import Link from 'next/link';
import { Lock, LockOpen } from 'lucide-react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { formatDate, formatTime, STATUS_LABEL } from './labels';
import type { PeriodError } from './period-api';

/** D13: every OPEN row offers Close and every CLOSED row offers Reopen; A1 decides on the server. */
export function PeriodTable({
  periods,
  onAction,
}: {
  periods: SettlementPeriod[];
  onAction: (period: SettlementPeriod) => void;
}) {
  if (periods.length === 0) {
    return (
      <EmptyState
        kind="first-use"
        testId="periods-empty"
        title="Chưa có kỳ đối soát nào để đóng hoặc mở lại."
      />
    );
  }
  // The list contract has account references, but no display names.
  const accounts = [...new Set(periods.map((period) => period.carrier_account_id))];
  return (
    <SectionCard title="Danh sách kỳ đối soát">
      <table
        role="table"
        aria-label="Kỳ đối soát"
        className="block w-full table-fixed text-left text-sm md:table"
      >
        <thead role="rowgroup" className="sr-only md:not-sr-only md:table-header-group">
          <tr role="row">
            <th scope="col" className="p-3">
              Kỳ
            </th>
            <th scope="col" className="p-3">
              Tài khoản hãng
            </th>
            <th scope="col" className="p-3">
              Trạng thái
            </th>
            <th scope="col" className="p-3">
              Đóng lúc
            </th>
            <th scope="col" className="p-3 text-right">
              <span className="sr-only">Thao tác</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="grid gap-3 md:table-row-group">
          {periods.map((p) => {
            const account = `Tài khoản ${accounts.indexOf(p.carrier_account_id) + 1}`;
            const status = STATUS_LABEL[p.status];
            const closedAt = p.closed_at ? formatTime(p.closed_at) : '—';
            const range = `${formatDate(p.period_start)} – ${formatDate(p.period_end)}`;
            const tone = p.status === 'OPEN' ? 'ok' : 'neutral';
            const action = p.status === 'OPEN' ? 'Đóng kỳ' : 'Mở lại kỳ';
            const ActionIcon = p.status === 'OPEN' ? Lock : LockOpen;
            const reference = (
              <details className="mt-1 text-xs text-(--text-secondary)">
                <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                <code className="break-all font-mono">{p.carrier_account_id}</code>
              </details>
            );
            return (
              <tr
                key={p.id}
                role="row"
                data-testid={`period-${p.id}`}
                className="grid min-w-0 rounded-lg border border-(--border-subtle) p-3 md:table-row md:rounded-none md:border-x-0 md:border-b-0"
              >
                <td role="cell" className="min-w-0 md:p-3">
                  <span className="clamp-2 font-medium tabular-nums" title={range}>
                    {range}
                  </span>
                  <dl className="mt-2 space-y-1 md:hidden">
                    <div className="flex flex-wrap gap-x-2">
                      <dt className="text-(--text-secondary)">Tài khoản hãng</dt>
                      <dd>
                        <span>{account}</span>
                        {reference}
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2">
                      <dt className="text-(--text-secondary)">Trạng thái</dt>
                      <dd>
                        <StatusBadge label={status} tone={tone} />
                      </dd>
                    </div>
                    <div className="flex flex-wrap gap-x-2">
                      <dt className="text-(--text-secondary)">Đóng lúc</dt>
                      <dd className="tabular-nums">{closedAt}</dd>
                    </div>
                  </dl>
                </td>
                <td role="cell" className="hidden p-3 md:table-cell">
                  <span className="clamp-2" title={account}>
                    {account}
                  </span>
                  {reference}
                </td>
                <td role="cell" className="hidden p-3 md:table-cell" data-testid={`status-${p.id}`}>
                  <StatusBadge label={status} tone={tone} />
                </td>
                <td role="cell" className="hidden p-3 tabular-nums md:table-cell">
                  <span className="clamp-2" title={closedAt}>
                    {closedAt}
                  </span>
                </td>
                <td role="cell" className="pt-2 text-right md:p-3">
                  <button
                    type="button"
                    className="btn-secondary size-10 p-0"
                    aria-label={action}
                    title={action}
                    onClick={() => onAction(p)}
                  >
                    <ActionIcon aria-hidden="true" size={16} />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </SectionCard>
  );
}

/** D16: one state per list failure, fixed text and the lookup code; a 401 has no lookup code. */
export function ListFailure({ failure, onRetry }: { failure: PeriodError; onRetry: () => void }) {
  if (failure.kind === 'session') return <SignInPanel />;
  if (failure.kind === 'forbidden') {
    return (
      <EmptyState
        kind="forbidden"
        testId="state-forbidden"
        title="Bạn không có quyền xem nội dung này (403)"
        description="Xem và đóng kỳ đối soát cần quyền chạy và rà soát đối soát."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Link href="/" className="btn-secondary">
              Về trang chủ
            </Link>
            <button type="button" className="btn-secondary" onClick={onRetry}>
              Kiểm tra lại quyền
            </button>
          </div>
        }
      >
        <CorrelationId value={failure.correlationId} disclosure />
      </EmptyState>
    );
  }
  return (
    <EmptyState
      kind="error"
      testId="periods-error"
      title="Không tải được danh sách kỳ"
      description="Kiểm tra kết nối rồi thử lại. Dữ liệu chưa được thay đổi."
      action={
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Thử lại
        </button>
      }
    >
      <CorrelationId value={failure.correlationId} disclosure />
    </EmptyState>
  );
}
