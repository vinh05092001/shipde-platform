'use client';

import React from 'react';
import type { MissingStatementItem } from '@shipde/contracts';
import { formatDateTime } from '../shipment-drafts/date-time';
import { MISSING_STATES } from './api';
import type { StateSummary } from './counts';
import { REASON_TEXT, STATE_TEXT } from './labels';

const ALERT_CARD = 'border-[var(--status-risk-border)] bg-[var(--status-risk-bg)]';
const WARN_CARD = 'border-[var(--status-warn-border)] bg-[var(--status-warn-bg)]';
const cardTone = (state: string) =>
  state === 'OVERDUE_MISSING_COD_SUSPECTED'
    ? ALERT_CARD
    : state === 'DATA_INCOMPLETE'
      ? WARN_CARD
      : '';
const at = (v: string | null) => (v === null ? '—' : (formatDateTime(v) ?? '—'));

/** D15: six counts over the loaded rows, zero included; partial while more pages exist. */
export function StateCards({ summary }: { summary: StateSummary }) {
  return (
    <section aria-labelledby="missing-summary-heading" className="space-y-2">
      <h2 id="missing-summary-heading" className="font-semibold">
        Sáu trạng thái thiếu bảng kê
      </h2>
      <p className="text-sm text-[var(--text-secondary)]" data-testid="missing-loaded">
        {summary.partial
          ? `Đếm trên ${summary.loaded} vận đơn đã tải; còn vận đơn chưa tải nên số đếm chưa đủ.`
          : `Đếm trên toàn bộ ${summary.loaded} vận đơn đã giao mà hãng chưa báo.`}
      </p>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {MISSING_STATES.map((state) => (
          <div
            key={state}
            className={`modern-card border p-4 ${cardTone(state)}`}
            data-testid={`missing-count-${state}`}
          >
            <dt className="text-sm font-medium">{STATE_TEXT[state].label}</dt>
            <dd className="text-2xl font-semibold">{summary.counts[state]}</dd>
            <dd className="text-xs text-[var(--text-secondary)]">{STATE_TEXT[state].hint}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** D18: one row per waybill; times in Asia/Ho_Chi_Minh, no money and no recipient data. */
export function MissingStatementsTable({
  rows,
  onHistory,
}: {
  rows: readonly MissingStatementItem[];
  onHistory: (row: MissingStatementItem) => void;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card)">
      <table className="modern-table" data-testid="missing-table">
        <caption className="sr-only">Vận đơn đã giao mà hãng chưa báo trên bảng kê</caption>
        <thead>
          <tr>
            <th scope="col">Mã vận đơn</th>
            <th scope="col">Giao lúc</th>
            <th scope="col">Trạng thái</th>
            <th scope="col">Đủ điều kiện (A)</th>
            <th scope="col">Chốt kỳ (B)</th>
            <th scope="col">Hạn chuyển tiền (C)</th>
            <th scope="col">Phiên bản chính sách</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.shipment_id} data-testid="missing-row" data-state={row.state}>
              <td>
                <span className="block font-mono">{row.tracking_code}</span>
                <button
                  type="button"
                  className="btn-secondary mt-1 whitespace-nowrap"
                  aria-haspopup="dialog"
                  aria-label={'Xem lịch sử vận đơn ' + row.tracking_code}
                  onClick={() => onHistory(row)}
                >
                  Xem lịch sử
                </button>
              </td>
              <td>{at(row.delivered_at)}</td>
              <td>
                {STATE_TEXT[row.state].label}
                {row.reason_code && (
                  <span className="block text-xs text-[var(--text-secondary)]">
                    {REASON_TEXT[row.reason_code]}
                  </span>
                )}
              </td>
              <td>{at(row.milestones?.a ?? null)}</td>
              <td>{at(row.milestones?.b ?? null)}</td>
              <td>{at(row.milestones?.c ?? null)}</td>
              <td className="font-mono text-xs break-all">{row.policy_version_id ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
