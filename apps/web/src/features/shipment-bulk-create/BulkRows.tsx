'use client';

import Link from 'next/link';
import React from 'react';
import { OK, RISK, WARN } from '../shipment-drafts/DraftOutcome';
import type { BulkJob, BulkRowInput } from './bulk-api';
import { rowView } from './row-outcome';

const TONE = { ok: OK, warn: WARN, risk: RISK, wait: 'text-sm text-[var(--text-muted)]' };

const SUMMARY: [keyof NonNullable<BulkJob['summary']>, string][] = [
  ['created', 'đã tạo'],
  ['create_failed', 'thất bại'],
  ['creating', 'đang chờ hãng'],
  ['outcome_unknown', 'chưa rõ'],
  ['rejected', 'bị từ chối'],
  ['not_confirmed', 'chưa xác nhận'],
];

/** D19: every frozen row in index order with its outcome and next action, answered or not. */
export function BulkRows({ rows, job }: { rows: BulkRowInput[]; job: BulkJob | null }) {
  const answered = new Map(job?.rows.map((r) => [r.index, r]));
  return (
    <div className="space-y-2">
      {job && (
        <p role="status" className="text-sm" data-testid="bulk-progress">
          Đã xử lý {job.progress.processed}/{job.progress.total} dòng
          {job.summary &&
            `: ${SUMMARY.filter(([k]) => job.summary?.[k])
              .map(([k, label]) => `${job.summary?.[k]} ${label}`)
              .join(', ')}`}
        </p>
      )}
      <ol className="space-y-2" data-testid="bulk-rows">
        {rows.map((row, index) => {
          const view = rowView(answered.get(index));
          return (
            <li
              key={row.draft_id}
              className="space-y-1"
              data-testid="bulk-row"
              data-outcome={answered.get(index)?.outcome ?? 'PENDING'}
            >
              <p className="text-sm">
                {index + 1}.{' '}
                <Link
                  className="font-mono break-all underline"
                  href={`/shipment-drafts/${encodeURIComponent(row.draft_id)}`}
                >
                  {row.draft_id}
                </Link>{' '}
                · phiên bản {row.version}
              </p>
              <div className={TONE[view.tone]}>
                <p>{view.text}</p>
                {view.next && <p>Bước tiếp theo: {view.next}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
