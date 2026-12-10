'use client';

import React from 'react';
import { List } from 'lucide-react';
import type { SettlementBatch, SettlementBatchPeriodTotals } from '@shipde/contracts';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatCard, type StatCardTone } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import {
  BatchCell,
  BatchMoney,
  bodyClass,
  headClass,
  headerClass,
  moneyHeaderClass,
  rowClass,
  tableClass,
} from './BatchCells';
import { BANK_BADGE, TRANSFER_BADGE, formatDate } from './labels';
import { BANK_OBSERVATION_LABEL } from './record-labels';

/** FEAT-BAT-02 Slice B plugs its record actions in here, one cell per batch row (D21). */
export type BatchActions = (batch: SettlementBatch) => React.ReactNode;

/** A2 period totals over every batch of the period, whatever the page (D12). */
export function PeriodTotals({ totals }: { totals: SettlementBatchPeriodTotals }) {
  const items: [string, number, StatCardTone, boolean?][] = [
    ['Số lô', totals.batch_count, 'brand'],
    ['Tổng hãng báo', totals.carrier_reported_amount_vnd, 'info', true],
    ['Vận đơn hãng khai', totals.carrier_reported_waybill_count, 'info'],
    ['Lô không khai số vận đơn', totals.batches_without_waybill_count, 'warn'],
    ['Tổng tiền ngân hàng đã phân bổ', totals.bank_received_amount_vnd, 'ok', true],
    ['Lô chưa có dữ liệu ngân hàng', totals.batches_without_bank_data, 'warn'],
  ];
  return (
    <div
      data-testid="period-totals"
      className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3"
    >
      {items.map(([label, value, tone, money]) => (
        <StatCard
          key={label}
          label={label}
          value={money ? <BatchMoney amount={value} /> : value}
          valueText={money ? `${value.toLocaleString('vi-VN')} đ` : String(value)}
          tone={value === 0 ? 'neutral' : tone}
        />
      ))}
    </div>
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
      <EmptyState title="Kỳ này chưa có lô đối soát nào." variant="plain" testId="batches-empty" />
    );
  return (
    <table role="table" className={tableClass}>
      <caption className="sr-only">Lô đối soát của kỳ</caption>
      <thead role="rowgroup" className={headClass}>
        <tr role="row">
          <th role="columnheader" scope="col" className={headerClass}>
            Mã lô của hãng
          </th>
          <th role="columnheader" scope="col" className={moneyHeaderClass}>
            Số tiền hãng báo
          </th>
          <th role="columnheader" scope="col" className={moneyHeaderClass}>
            Vận đơn hãng khai
          </th>
          <th role="columnheader" scope="col" className={headerClass}>
            Hãng chuyển tiền
          </th>
          <th role="columnheader" scope="col" className={headerClass}>
            Ngân hàng
          </th>
          <th role="columnheader" scope="col" className="md:w-40">
            <span className="sr-only">Thao tác</span>
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup" className={bodyClass}>
        {batches.map((batch) => {
          const transfer = TRANSFER_BADGE[batch.carrier_transfer_status];
          const bank = BANK_BADGE[batch.bank_status];
          return (
            <tr
              role="row"
              key={batch.id}
              data-testid={`batch-row-${batch.id}`}
              className={rowClass}
            >
              <BatchCell label="Mã lô của hãng">
                <span className="block truncate font-mono" title={batch.external_batch_ref}>
                  {batch.external_batch_ref}
                </span>
              </BatchCell>
              <BatchCell label="Số tiền hãng báo" numeric>
                <BatchMoney amount={batch.carrier_reported_amount_vnd} />
              </BatchCell>
              <BatchCell label="Vận đơn hãng khai" numeric>
                {batch.carrier_reported_waybill_count ?? 'Không khai'}
              </BatchCell>
              <BatchCell label="Hãng chuyển tiền">
                <StatusBadge
                  {...transfer}
                  testId={`transfer-${batch.id}`}
                  title={transfer.label}
                  className="inline-block! max-w-full truncate align-middle [&>span]:mr-1 [&>span]:inline-block"
                />
                {batch.carrier_reported_on && (
                  <span
                    className="block truncate text-(--text-secondary)"
                    title={formatDate(batch.carrier_reported_on)}
                  >
                    {formatDate(batch.carrier_reported_on)}
                  </span>
                )}
              </BatchCell>
              <BatchCell label="Ngân hàng" numeric>
                <StatusBadge
                  {...bank}
                  testId={`bank-${batch.id}`}
                  title={bank.label}
                  className="inline-block! max-w-full truncate align-middle [&>span]:mr-1 [&>span]:inline-block"
                />
                {batch.bank_received_amount_vnd !== null && (
                  <BatchMoney amount={batch.bank_received_amount_vnd} />
                )}
                {batch.bank_observed_amount_vnd !== null && (
                  <div className="text-sm">
                    <span>{BANK_OBSERVATION_LABEL}: </span>
                    <BatchMoney amount={batch.bank_observed_amount_vnd} />
                  </div>
                )}
              </BatchCell>
              <BatchCell label="Thao tác">
                <div className="flex flex-wrap justify-end gap-1">
                  {renderActions?.(batch)}
                  <button
                    type="button"
                    className="btn-secondary size-11 justify-center p-0!"
                    aria-label={`Xem vận đơn của lô ${batch.external_batch_ref}`}
                    title="Xem vận đơn"
                    aria-pressed={openId === batch.id}
                    onClick={() => onOpen(batch)}
                  >
                    <List aria-hidden="true" size={16} />
                  </button>
                </div>
              </BatchCell>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
