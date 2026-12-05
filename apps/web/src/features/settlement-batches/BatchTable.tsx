'use client';

import React from 'react';
import type { SettlementBatch, SettlementBatchPeriodTotals } from '@shipde/contracts';
import { Money } from '@/components/ui/OperationalComponents';
import { BANK_BADGE, TRANSFER_BADGE, formatDate } from './labels';

/** FEAT-BAT-02 Slice B plugs its record actions in here, one cell per batch row (D21). */
export type BatchActions = (batch: SettlementBatch) => React.ReactNode;

function Badge({ badge, testId }: { badge: { label: string; className: string }; testId: string }) {
  return (
    <span data-testid={testId} className={`rounded px-2 py-0.5 ${badge.className}`}>
      {badge.label}
    </span>
  );
}

/** A2 period totals over every batch of the period, whatever the page (D12). */
export function PeriodTotals({ totals }: { totals: SettlementBatchPeriodTotals }) {
  const items: [string, React.ReactNode][] = [
    ['Số lô', totals.batch_count],
    ['Tổng hãng báo', <Money key="a" amount={totals.carrier_reported_amount_vnd} />],
    ['Vận đơn hãng khai', totals.carrier_reported_waybill_count],
    ['Lô không khai số vận đơn', totals.batches_without_waybill_count],
    ['Tổng ngân hàng ghi nhận', <Money key="b" amount={totals.bank_received_amount_vnd} />],
    ['Lô chưa có dữ liệu ngân hàng', totals.batches_without_bank_data],
  ];
  return (
    <dl data-testid="period-totals" className="grid gap-3 text-sm sm:grid-cols-3">
      {items.map(([label, value]) => (
        <div key={label} className="rounded-lg bg-(--bg-subtle) p-3">
          <dt className="text-(--text-secondary)">{label}</dt>
          <dd className="font-semibold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One period's batches: amount, stated count and the two independent statuses (D22). */
export function BatchTable({
  batches,
  openId,
  onOpen,
  renderActions,
}: {
  batches: SettlementBatch[];
  openId: string | null;
  onOpen: (batch: SettlementBatch) => void;
  renderActions?: BatchActions;
}) {
  if (batches.length === 0)
    return (
      <p data-testid="batches-empty" className="text-sm text-(--text-secondary)">
        Kỳ này chưa có lô đối soát nào.
      </p>
    );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Lô đối soát của kỳ</caption>
        <thead>
          <tr className="text-left">
            <th scope="col">Mã lô của hãng</th>
            <th scope="col" className="text-right">
              Số tiền hãng báo
            </th>
            <th scope="col" className="text-right">
              Vận đơn hãng khai
            </th>
            <th scope="col">Hãng chuyển tiền</th>
            <th scope="col">Ngân hàng</th>
            <th scope="col">
              <span className="sr-only">Thao tác</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {batches.map((batch) => (
            <tr key={batch.id} data-testid={`batch-row-${batch.id}`}>
              <td className="font-mono">{batch.external_batch_ref}</td>
              <td className="text-right">
                <Money amount={batch.carrier_reported_amount_vnd} />
              </td>
              <td className="text-right tabular-nums">
                {batch.carrier_reported_waybill_count ?? (
                  <span className="text-(--text-muted)">Không khai</span>
                )}
              </td>
              <td>
                <Badge
                  badge={TRANSFER_BADGE[batch.carrier_transfer_status]}
                  testId={`transfer-${batch.id}`}
                />
                {batch.carrier_reported_on && (
                  <span className="ml-2 text-(--text-secondary)">
                    {formatDate(batch.carrier_reported_on)}
                  </span>
                )}
              </td>
              <td>
                <Badge badge={BANK_BADGE[batch.bank_status]} testId={`bank-${batch.id}`} />
                {batch.bank_received_amount_vnd !== null && (
                  <span className="ml-2">
                    <Money amount={batch.bank_received_amount_vnd} />
                  </span>
                )}
              </td>
              <td>
                <div className="flex flex-wrap justify-end gap-2">
                  {renderActions?.(batch)}
                  <button
                    type="button"
                    className="btn-secondary"
                    aria-pressed={openId === batch.id}
                    onClick={() => onOpen(batch)}
                  >
                    Xem vận đơn
                    <span className="sr-only">{` của lô ${batch.external_batch_ref}`}</span>
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
