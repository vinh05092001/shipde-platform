'use client';

import type { PickupHandover } from '@shipde/contracts';
import React from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { formatVietnamTime } from '../tracking/timestamp';
import { OUTCOME_LABEL, STATUS_TEXT, TONE_CLASS } from './labels';

/** D11: the recorded handover, expected against handed over, exactly as the API answered. */
export function HandoverResult({ handover, id }: { handover: PickupHandover; id: string }) {
  const [title, detail] = STATUS_TEXT[handover.status];
  const tone = handover.status === 'COMPLETE' ? 'ok' : 'warn';
  return (
    <div className="space-y-3" data-testid={`handover-${handover.status.toLowerCase()}`}>
      <div role="status" className={`space-y-1 rounded-lg border p-3 text-sm ${TONE_CLASS[tone]}`}>
        <p className="font-semibold">{title}</p>
        <p>{detail}</p>
        <p>Ghi nhận lúc {formatVietnamTime(handover.recorded_at)}</p>
        <CorrelationId value={id} />
      </div>
      <dl className="grid grid-cols-3 gap-2 text-center text-sm" data-testid="handover-counts">
        {(
          [
            ['Dự kiến', handover.expected_count],
            ['Đã giao', handover.handed_over_count],
            ['Không giao', handover.missing_count],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-lg border border-(--border-subtle) p-2">
            <dt className="text-(--text-secondary)">{label}</dt>
            <dd className="text-lg font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Kết quả bàn giao từng vận đơn</caption>
        <thead>
          <tr>
            <th scope="col">Vận đơn</th>
            <th scope="col">Kết quả</th>
          </tr>
        </thead>
        <tbody>
          {handover.items.map((item) => (
            <tr key={item.shipment_id} data-testid="handover-item">
              <td>
                <code className="font-mono text-xs break-all">{item.shipment_id}</code>
              </td>
              <td className={item.outcome === 'MISSING' ? 'text-(--status-warn-text)' : ''}>
                {OUTCOME_LABEL[item.outcome]}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
