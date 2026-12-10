'use client';

import type { PickupHandover } from '@shipde/contracts';
import React from 'react';
import { ClipboardCheck, ListChecks } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard, type StatCardTone } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { formatVietnamTime } from '../tracking/timestamp';
import { OUTCOME_LABEL, STATUS_TEXT } from './labels';

/** The pickup contract has no waybill number. Keep the stored ID available on explicit request. */
export function ParcelReference({ shipmentId }: { shipmentId: string }) {
  return (
    <details className="min-w-0 text-xs text-(--text-secondary)">
      <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
      <code className="font-mono break-all text-(--text-muted)">{shipmentId}</code>
    </details>
  );
}

/** D11: the recorded handover, expected against handed over, exactly as the API answered. */
export function HandoverResult({ handover, id }: { handover: PickupHandover; id: string }) {
  const [title, detail] = STATUS_TEXT[handover.status];
  const tone = handover.status === 'COMPLETE' ? 'ok' : 'warn';
  const counts: [string, number, StatCardTone][] = [
    ['Dự kiến', handover.expected_count, 'info'],
    ['Đã giao', handover.handed_over_count, 'ok'],
    ['Không giao', handover.missing_count, 'warn'],
  ];
  return (
    <div
      className="console-stack min-w-0"
      data-testid={`handover-${handover.status.toLowerCase()}`}
    >
      <SectionCard title="Kết quả bàn giao" icon={ClipboardCheck}>
        <div role="status" className="space-y-2 text-sm">
          <StatusBadge label={title} tone={tone} />
          <p>{detail}</p>
          <p className="tabular-nums">Ghi nhận lúc {formatVietnamTime(handover.recorded_at)}</p>
          <CorrelationId value={id} disclosure />
        </div>
      </SectionCard>
      <div className="grid min-w-0 gap-3 sm:grid-cols-3" data-testid="handover-counts">
        {counts.map(([label, value, countTone]) => (
          <StatCard
            key={label}
            label={label}
            value={value}
            valueText={String(value)}
            tone={value === 0 ? 'neutral' : countTone}
          />
        ))}
      </div>
      <SectionCard title="Kết quả bàn giao từng vận đơn" icon={ListChecks}>
        <table
          className="block w-full text-left text-sm sm:table"
          aria-label="Kết quả bàn giao từng vận đơn"
          role="table"
        >
          <thead className="hidden sm:table-header-group" role="rowgroup">
            <tr role="row" className="border-b border-(--border-subtle)">
              <th scope="col" role="columnheader" className="py-2 pr-3">
                Vận đơn
              </th>
              <th scope="col" role="columnheader" className="py-2">
                Kết quả
              </th>
            </tr>
          </thead>
          <tbody className="grid gap-2 sm:table-row-group" role="rowgroup">
            {handover.items.map((item, index) => (
              <tr
                key={item.shipment_id}
                role="row"
                data-testid="handover-item"
                className="grid min-w-0 gap-2 rounded-md border border-(--border-subtle) p-3 sm:table-row sm:border-0 sm:border-b sm:p-0 sm:last:border-b-0"
              >
                <td role="cell" className="min-w-0 align-top sm:py-2 sm:pr-3">
                  <p className="font-medium">Kiện {index + 1}</p>
                  <ParcelReference shipmentId={item.shipment_id} />
                </td>
                <td role="cell" className="min-w-0 align-top sm:py-2">
                  <StatusBadge
                    label={OUTCOME_LABEL[item.outcome]}
                    tone={item.outcome === 'MISSING' ? 'warn' : 'ok'}
                    title={OUTCOME_LABEL[item.outcome]}
                    className="max-w-full truncate"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </SectionCard>
    </div>
  );
}
