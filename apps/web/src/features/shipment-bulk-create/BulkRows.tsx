'use client';

import Link from 'next/link';
import React, { useState } from 'react';
import { MAX_PRINT_IDS } from '../labels/label-print-api';
import { OK, RISK, WARN } from '../shipment-drafts/DraftOutcome';
import type { BulkJob, BulkRow, BulkRowInput } from './bulk-api';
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

function createdShipmentId(row: BulkRow | undefined): string | undefined {
  if (row?.outcome === 'COMMAND' && row.command.status === 'CREATED') {
    return row.command.shipment_id?.toLowerCase();
  }
}

/** D19: every frozen row in index order with its outcome and next action, answered or not. */
export function BulkRows({
  rows,
  job,
  allowPrintSelection,
}: {
  rows: BulkRowInput[];
  job: BulkJob | null;
  allowPrintSelection: boolean;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const answered = new Map(job?.rows.map((r) => [r.index, r]));
  const printIds = new Set<string>();
  if (allowPrintSelection) {
    for (const row of answered.values()) {
      const id = createdShipmentId(row);
      if (id && selected.has(id)) printIds.add(id);
    }
  }
  const atPrintLimit = printIds.size >= MAX_PRINT_IDS;

  const chooseForPrint = (id: string, checked: boolean) => {
    const next = new Set(printIds);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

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
          const outcome = answered.get(index);
          const view = rowView(outcome);
          const shipmentId = allowPrintSelection ? createdShipmentId(outcome) : undefined;
          return (
            <li
              key={row.draft_id}
              className="space-y-1"
              data-testid="bulk-row"
              data-outcome={outcome?.outcome ?? 'PENDING'}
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
              {shipmentId && (
                <label className="flex min-h-6 w-fit items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={printIds.has(shipmentId)}
                    disabled={atPrintLimit && !printIds.has(shipmentId)}
                    onChange={(event) => chooseForPrint(shipmentId, event.target.checked)}
                  />
                  Chọn để in nhãn
                </label>
              )}
            </li>
          );
        })}
      </ol>
      {atPrintLimit && <p role="status">Đã chọn tối đa {MAX_PRINT_IDS} vận đơn mỗi lượt in.</p>}
      {printIds.size > 0 && (
        <Link
          className="btn-secondary"
          prefetch={false}
          href={`/shipments/labels?ids=${[...printIds].join(',')}`}
        >
          Mở trang in {printIds.size} nhãn
        </Link>
      )}
    </div>
  );
}
