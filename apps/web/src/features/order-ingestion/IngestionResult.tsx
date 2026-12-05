import React, { useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { IngestResult, IngestRow } from './ingestion-api';
import { OrderView } from './OrderView';
import { OUTCOME_LABEL, OUTCOME_TONE, ROW_CODE_LABEL, SOURCE_LABEL, TONE_CLASS } from './labels';

/**
 * D22: counts, batch id and one line per sent row, with the order id or the row's error; a created
 * or replayed row's order opens in place over getOrder (B2, D24).
 */
export function IngestionResult({
  result,
  correlationId,
  token,
  onExpired,
}: {
  result: IngestResult;
  correlationId: string;
  token: string;
  onExpired: () => void;
}) {
  return (
    <div data-testid="ingest-result" className="space-y-3">
      <p role="status" className="font-semibold">
        Đã xử lý lô đơn {SOURCE_LABEL[result.source_system]}: {result.created} đơn mới,{' '}
        {result.replayed} đơn đã có từ trước, {result.rejected} dòng bị từ chối.
      </p>
      <p className="text-xs text-(--text-secondary)">
        Mã lô:{' '}
        <code className="font-mono break-all" data-testid="ingest-batch-id">
          {result.batch_id}
        </code>
      </p>
      <CorrelationId value={correlationId} />
      <table className="w-full text-left text-sm" data-testid="ingest-rows">
        <caption className="sr-only">Kết quả từng dòng</caption>
        <thead>
          <tr>
            <th scope="col">Dòng</th>
            <th scope="col">Mã đơn nguồn</th>
            <th scope="col">Kết quả</th>
            <th scope="col">Chi tiết</th>
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row) => (
            <Row key={row.row_no} row={row} token={token} onExpired={onExpired} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Row({ row, token, onExpired }: { row: IngestRow; token: string; onExpired: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <tr
      data-testid={`ingest-row-${row.row_no}`}
      className="border-t border-(--border-subtle) align-top"
    >
      <td className="py-2 pr-3">{row.row_no}</td>
      <td className="py-2 pr-3 font-mono break-all">{row.external_order_id ?? '—'}</td>
      <td className="py-2 pr-3">
        <span
          className={`rounded border px-2 py-0.5 text-xs ${TONE_CLASS[OUTCOME_TONE[row.outcome]]}`}
        >
          {OUTCOME_LABEL[row.outcome]}
        </span>
      </td>
      <td className="py-2">
        {row.order_id && (
          <div className="space-y-1">
            <p className="text-xs">
              Mã đơn Ship Dễ: <code className="font-mono break-all">{row.order_id}</code>
            </p>
            <button
              type="button"
              className="btn-secondary text-xs"
              aria-expanded={open}
              data-testid={`ingest-open-${row.row_no}`}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? 'Ẩn đơn' : 'Xem đơn'}
            </button>
            {open && <OrderView token={token} orderId={row.order_id} onExpired={onExpired} />}
          </div>
        )}
        {row.error && (
          <div className="space-y-1">
            <p>
              {ROW_CODE_LABEL[row.error.code] ?? row.error.code} ({row.error.status})
            </p>
            {row.error.fields.length > 0 && (
              <ul className="list-disc pl-5 text-xs">
                {row.error.fields.map((f) => (
                  <li key={`${f.field}:${f.code}`}>
                    <code>{f.field}</code>: {f.code}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </td>
    </tr>
  );
}
