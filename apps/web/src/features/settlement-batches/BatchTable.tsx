'use client';

import React from 'react';
import type { SettlementBatch, SettlementBatchPeriodTotals } from '@shipde/contracts';
import { Money } from '@/components/ui/OperationalComponents';
import { BANK_BADGE, TRANSFER_BADGE, formatDate } from './labels';

/** FEAT-BAT-02 Slice B plugs its record actions in here, one cell per batch row (D21). */
export type BatchActions = (batch: SettlementBatch) => React.ReactNode;

function Badge({
  badge,
  testId,
}: {
  badge: { label: string; className: string };
  testId?: string;
}) {
  return (
    <span data-testid={testId} className={`rounded px-2 py-0.5 ${badge.className}`}>
      {badge.label}
    </span>
  );
}

function TransferStatus({ batch, testId }: { batch: SettlementBatch; testId?: string }) {
  return (
    <>
      <Badge badge={TRANSFER_BADGE[batch.carrier_transfer_status]} testId={testId} />
      {batch.carrier_reported_on && (
        <span className="ml-2 text-(--text-secondary) max-md:ml-0 max-md:mt-1 max-md:block">
          {formatDate(batch.carrier_reported_on)}
        </span>
      )}
    </>
  );
}

function BankStatus({ batch, testId }: { batch: SettlementBatch; testId?: string }) {
  return (
    <>
      <Badge badge={BANK_BADGE[batch.bank_status]} testId={testId} />
      {batch.bank_received_amount_vnd !== null && (
        <span className="ml-2 max-md:ml-0 max-md:mt-1 max-md:block max-md:whitespace-nowrap">
          <Money amount={batch.bank_received_amount_vnd} />
        </span>
      )}
    </>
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
    <dl
      data-testid="period-totals"
      className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3 sm:gap-3"
    >
      {items.map(([label, value]) => (
        <div key={label} className="rounded-lg bg-(--bg-subtle) p-2 sm:p-3">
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
    <div className="relative overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Lô đối soát của kỳ</caption>
        <thead>
          <tr className="text-left">
            <th scope="col">Mã lô của hãng</th>
            <th scope="col" className="hidden text-right md:table-cell">
              Số tiền hãng báo
            </th>
            <th scope="col" className="hidden text-right md:table-cell">
              Vận đơn hãng khai
            </th>
            <th scope="col" className="hidden md:table-cell">
              Hãng chuyển tiền
            </th>
            <th scope="col" className="hidden md:table-cell">
              Ngân hàng
            </th>
            <th scope="col">
              <span className="sr-only">Thao tác</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {batches.map((batch) => (
            <tr
              key={batch.id}
              data-testid={`batch-row-${batch.id}`}
              className="max-md:border-t max-md:border-(--border-subtle)"
            >
              <td className="max-md:py-3 max-md:pr-3 max-md:align-top!">
                <span className="font-mono max-md:break-all">{batch.external_batch_ref}</span>
                <dl className="mt-2 space-y-2 text-xs md:hidden">
                  <div>
                    <dt className="text-(--text-secondary)">Số tiền hãng báo</dt>
                    <dd>
                      <Money amount={batch.carrier_reported_amount_vnd} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-(--text-secondary)">Vận đơn hãng khai</dt>
                    <dd className="tabular-nums">
                      {batch.carrier_reported_waybill_count ?? 'Không khai'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-(--text-secondary)">Hãng chuyển tiền</dt>
                    <dd className="mt-0.5">
                      <TransferStatus batch={batch} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-(--text-secondary)">Ngân hàng</dt>
                    <dd className="mt-0.5">
                      <BankStatus batch={batch} />
                    </dd>
                  </div>
                </dl>
              </td>
              <td className="hidden text-right md:table-cell">
                <Money amount={batch.carrier_reported_amount_vnd} />
              </td>
              <td className="hidden text-right tabular-nums md:table-cell">
                {batch.carrier_reported_waybill_count ?? (
                  <span className="text-(--text-muted)">Không khai</span>
                )}
              </td>
              <td className="hidden md:table-cell">
                <TransferStatus batch={batch} testId={`transfer-${batch.id}`} />
              </td>
              <td className="hidden md:table-cell">
                <BankStatus batch={batch} testId={`bank-${batch.id}`} />
              </td>
              <td className="max-md:w-36 max-md:py-3 max-md:align-top!">
                <div className="flex flex-wrap justify-end gap-2 max-md:flex-col max-md:[&_button]:px-2">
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
