'use client';

import React from 'react';
import type { SettlementBatchWaybill, SettlementBatchWaybillTotals } from '@shipde/contracts';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatCard } from '@/components/ui/StatCard';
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
import { CONTROL_BADGE, COUNT_BADGE } from './labels';

/** A3 whole-batch totals with the amount flag and the waybill count flag, side by side (D16, D20). */
export function WaybillTotals({ totals }: { totals: SettlementBatchWaybillTotals }) {
  const control = CONTROL_BADGE[totals.control_status];
  const count = COUNT_BADGE[totals.waybill_count_status];
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap gap-2">
        <StatusBadge {...control} testId="control-status" />
        <StatusBadge {...count} testId="count-status" />
      </div>
      <div className="grid min-w-0 gap-2 sm:grid-cols-3">
        <StatCard
          label="Số vận đơn trong lô"
          value={totals.line_count}
          tone={totals.line_count === 0 ? 'neutral' : 'info'}
          hint={
            totals.carrier_reported_waybill_count === null
              ? undefined
              : `Hãng khai ${totals.carrier_reported_waybill_count}`
          }
        />
        <StatCard
          label="Thực nhận"
          value={<BatchMoney amount={totals.net_vnd} />}
          tone={totals.net_vnd === 0 ? 'neutral' : totals.net_vnd < 0 ? 'risk' : 'ok'}
          hint={`COD ${totals.cod_vnd.toLocaleString('vi-VN')} đ − Phí ${totals.fee_total_vnd.toLocaleString('vi-VN')} đ`}
        />
        <StatCard
          label="Chênh lệch so với số tiền lô"
          value={<BatchMoney amount={totals.difference_vnd} showSign />}
          valueTestId="difference"
          tone={totals.difference_vnd === 0 ? 'neutral' : 'risk'}
          hint={`Lô ${totals.carrier_reported_amount_vnd.toLocaleString('vi-VN')} đ`}
        />
      </div>
    </div>
  );
}

/** The batch's member waybills, ordered by statement row (D19). */
export function WaybillTable({ lines }: { lines: SettlementBatchWaybill[] }) {
  if (lines.length === 0)
    return (
      <EmptyState
        title="Lô này chưa có vận đơn nào từ bảng kê hãng."
        variant="plain"
        testId="waybills-empty"
      />
    );
  return (
    <table role="table" className={tableClass}>
      <caption className="sr-only">Vận đơn trong lô</caption>
      <thead role="rowgroup" className={headClass}>
        <tr role="row">
          <th role="columnheader" scope="col" className={headerClass}>
            Dòng bảng kê
          </th>
          <th role="columnheader" scope="col" className={headerClass}>
            Mã vận đơn
          </th>
          <th role="columnheader" scope="col" className={moneyHeaderClass}>
            COD
          </th>
          <th role="columnheader" scope="col" className={moneyHeaderClass}>
            Phí
          </th>
          <th role="columnheader" scope="col" className={moneyHeaderClass}>
            Thực nhận
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup" className={bodyClass}>
        {lines.map((line) => (
          <tr role="row" key={line.id} data-testid={`waybill-${line.id}`} className={rowClass}>
            <BatchCell label="Dòng bảng kê">{line.row_number}</BatchCell>
            <BatchCell label="Mã vận đơn">
              <span className="block truncate font-mono" title={line.waybill}>
                {line.waybill}
              </span>
            </BatchCell>
            <BatchCell label="COD" numeric>
              <BatchMoney amount={line.cod_vnd} />
            </BatchCell>
            <BatchCell label="Phí" numeric>
              <BatchMoney amount={line.fee_total_vnd} />
            </BatchCell>
            <BatchCell label="Thực nhận" numeric>
              <BatchMoney amount={line.net_vnd} />
            </BatchCell>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
