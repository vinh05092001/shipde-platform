'use client';

import React from 'react';
import type { MissingStatementItem } from '@shipde/contracts';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { formatDateTime } from '../shipment-drafts/date-time';
import { MISSING_STATES, type MissingState } from './api';
import type { StateSummary } from './counts';
import { REASON_TEXT, STATE_TEXT } from './labels';

function stateTone(state: MissingState) {
  if (state === 'OVERDUE_MISSING_COD_SUSPECTED') return 'risk';
  if (state === 'DATA_INCOMPLETE') return 'warn';
  return 'neutral';
}

/** D15: six counts over the loaded rows, zero included; partial while more pages exist. */
export function StateCards({
  summary,
  status,
  onStatus,
}: {
  summary: StateSummary;
  status: MissingState | '';
  onStatus: (state: MissingState | '') => void;
}) {
  return (
    <section aria-labelledby="missing-summary-heading" className="space-y-2">
      <h2 id="missing-summary-heading" className="console-card-title">
        Sáu trạng thái thiếu bảng kê
      </h2>
      <p className="text-sm text-(--text-secondary)" data-testid="missing-loaded">
        {summary.partial
          ? `Đếm trên ${summary.loaded} vận đơn đã tải. Còn vận đơn chưa tải nên số đếm chưa đủ.`
          : `Đếm trên toàn bộ ${summary.loaded} vận đơn đã giao mà hãng chưa báo.`}
      </p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {MISSING_STATES.map((state) => (
          <StatCard
            key={state}
            testId={`missing-count-${state}`}
            label={STATE_TEXT[state].label}
            value={summary.counts[state]}
            hint={STATE_TEXT[state].hint}
            tone={summary.counts[state] ? stateTone(state) : 'neutral'}
            pressed={status === state}
            onClick={() => onStatus(status === state ? '' : state)}
          />
        ))}
      </div>
    </section>
  );
}

const milestones = [
  ['a', 'Đủ điều kiện (A)'],
  ['b', 'Chốt kỳ (B)'],
  ['c', 'Hạn chuyển tiền (C)'],
] as const;

/** D18: policy version is visible but secondary to the waybill and its classification. */
export function MissingStatementsTable({
  rows,
  onHistory,
}: {
  rows: readonly MissingStatementItem[];
  onHistory: (row: MissingStatementItem) => void;
}) {
  return (
    <table className="block w-full text-left text-sm lg:table" data-testid="missing-table">
      <caption className="sr-only">Vận đơn đã giao mà hãng chưa báo trên bảng kê</caption>
      <thead className="sr-only bg-(--bg-subtle) text-(--text-secondary) lg:not-sr-only lg:table-header-group">
        <tr>
          {['Vận đơn', 'Trạng thái', 'Mốc đối soát', 'Thao tác'].map((label) => (
            <th key={label} scope="col" className="px-4 py-2 font-medium">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="block divide-y divide-(--border-card) lg:table-row-group">
        {rows.map((row) => (
          <tr
            key={row.shipment_id}
            data-testid="missing-row"
            data-state={row.state}
            className="grid gap-3 px-4 py-3 lg:table-row"
          >
            <td className="min-w-0 lg:px-4 lg:py-3">
              <span className="block break-all font-mono font-semibold">{row.tracking_code}</span>
              <span className="block text-meta text-(--text-secondary)">
                Giao lúc · {formatDateTime(row.delivered_at) ?? '—'}
              </span>
              <span className="mt-1 block text-meta text-(--text-secondary)">
                Phiên bản chính sách
                <span className="block break-all font-mono">{row.policy_version_id ?? '—'}</span>
              </span>
            </td>
            <td className="min-w-0 lg:px-4 lg:py-3">
              <StatusBadge tone={stateTone(row.state)} label={STATE_TEXT[row.state].label} />
              {row.reason_code && (
                <span className="mt-1 block text-meta text-(--text-secondary)">
                  {REASON_TEXT[row.reason_code]}
                </span>
              )}
            </td>
            <td className="lg:px-4 lg:py-3">
              <dl className="grid gap-1 text-meta">
                {milestones.map(([key, label]) => (
                  <div key={key} className="flex flex-wrap justify-between gap-x-3">
                    <dt className="text-(--text-secondary)">{label}</dt>
                    <dd className="tabular-nums">{formatDateTime(row.milestones?.[key]) ?? '—'}</dd>
                  </div>
                ))}
              </dl>
            </td>
            <td className="lg:px-4 lg:py-3">
              <button
                type="button"
                className="btn-secondary whitespace-nowrap"
                aria-haspopup="dialog"
                aria-label={`Xem lịch sử vận đơn ${row.tracking_code}`}
                onClick={() => onHistory(row)}
              >
                Xem lịch sử
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
