'use client';

import React from 'react';
import type { SettlementBatchWaybill, SettlementBatchWaybillTotals } from '@shipde/contracts';
import { Money } from '@/components/ui/OperationalComponents';
import { CONTROL_BADGE, COUNT_BADGE } from './labels';

/** A3 whole-batch totals with the amount flag and the waybill count flag, side by side (D16, D20). */
export function WaybillTotals({ totals }: { totals: SettlementBatchWaybillTotals }) {
  const control = CONTROL_BADGE[totals.control_status];
  const count = COUNT_BADGE[totals.waybill_count_status];
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap gap-2">
        <span data-testid="control-status" className={`rounded px-2 py-0.5 ${control.className}`}>
          {control.label}
        </span>
        <span data-testid="count-status" className={`rounded px-2 py-0.5 ${count.className}`}>
          {count.label}
        </span>
      </div>
      <dl className="grid gap-2 sm:grid-cols-3">
        <div>
          <dt className="text-(--text-secondary)">Số vận đơn trong lô</dt>
          <dd className="font-semibold tabular-nums">
            {totals.line_count}
            {totals.carrier_reported_waybill_count !== null &&
              ` / hãng khai ${totals.carrier_reported_waybill_count}`}
          </dd>
        </div>
        <div>
          <dt className="text-(--text-secondary)">COD − phí = thực nhận</dt>
          <dd>
            <Money amount={totals.cod_vnd} /> − <Money amount={totals.fee_total_vnd} /> ={' '}
            <Money amount={totals.net_vnd} />
          </dd>
        </div>
        <div>
          <dt className="text-(--text-secondary)">So với số tiền lô</dt>
          <dd data-testid="difference">
            <Money amount={totals.carrier_reported_amount_vnd} /> · chênh lệch{' '}
            <Money amount={totals.difference_vnd} showSign />
          </dd>
        </div>
      </dl>
    </div>
  );
}

/** The batch's member waybills, ordered by statement row (D19). */
export function WaybillTable({ lines }: { lines: SettlementBatchWaybill[] }) {
  if (lines.length === 0)
    return (
      <p data-testid="waybills-empty" className="text-sm text-(--text-secondary)">
        Lô này chưa có vận đơn nào từ bảng kê hãng.
      </p>
    );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Vận đơn trong lô</caption>
        <thead>
          <tr className="text-left">
            <th scope="col">Dòng bảng kê</th>
            <th scope="col">Mã vận đơn</th>
            <th scope="col" className="text-right">
              COD
            </th>
            <th scope="col" className="text-right">
              Phí
            </th>
            <th scope="col" className="text-right">
              Thực nhận
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.id} data-testid={`waybill-${line.id}`}>
              <td className="tabular-nums">{line.row_number}</td>
              <td className="font-mono">{line.waybill}</td>
              <td className="text-right">
                <Money amount={line.cod_vnd} />
              </td>
              <td className="text-right">
                <Money amount={line.fee_total_vnd} />
              </td>
              <td className="text-right">
                <Money amount={line.net_vnd} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
