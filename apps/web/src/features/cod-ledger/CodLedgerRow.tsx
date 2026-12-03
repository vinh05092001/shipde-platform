'use client';

import React, { useId, useState } from 'react';
import type { CodLedgerEntry } from '@shipde/contracts';
import { Money } from '@/components/ui/OperationalComponents';
import { CARRIER_LABEL, STATE_BADGE, STATE_HINT, formatTimestamp } from './labels';

export const LEDGER_COLUMNS = 8;

function NoAmount({ label }: { label: string }) {
  return (
    <span className="text-(--text-muted)">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** One delivered COD shipment: expected against carrier-reported COD, with a statement drill-down. */
export function CodLedgerRow({ entry }: { entry: CodLedgerEntry }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const state = STATE_BADGE[entry.state];
  const multiple = entry.state === 'MULTIPLE_STATEMENTS';
  return (
    <>
      <tr data-testid={`ledger-row-${entry.shipment_id}`}>
        <td className="font-mono">{entry.tracking_code}</td>
        <td className="font-mono">{entry.order_code}</td>
        <td>{CARRIER_LABEL[entry.carrier_code]}</td>
        <td className="tabular-nums">{formatTimestamp(entry.delivered_at)}</td>
        <td className="text-right">
          <Money amount={entry.expected_cod_vnd} />
        </td>
        <td className="text-right">
          {entry.carrier_reported_cod_vnd === null ? (
            <NoAmount label={multiple ? 'Xem từng bảng kê' : 'Hãng chưa báo'} />
          ) : (
            <Money amount={entry.carrier_reported_cod_vnd} />
          )}
        </td>
        <td className="text-right">
          {entry.difference_vnd === null ? (
            <NoAmount label="Chưa tính chênh lệch" />
          ) : (
            <Money amount={entry.difference_vnd} showSign />
          )}
        </td>
        <td>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded px-2 py-0.5 ${state.className}`}>{state.label}</span>
            <button
              type="button"
              className="btn-secondary"
              aria-expanded={open}
              aria-controls={detailId}
              onClick={() => setOpen((value) => !value)}
            >
              {open ? 'Ẩn chi tiết' : 'Xem chi tiết'}
              <span className="sr-only">{` vận đơn ${entry.tracking_code}`}</span>
            </button>
          </div>
        </td>
      </tr>
      <tr id={detailId} hidden={!open} data-testid={`ledger-detail-${entry.shipment_id}`}>
        <td colSpan={LEDGER_COLUMNS} className="bg-(--bg-subtle)">
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <p className="font-semibold">{state.label}</p>
              <p className="text-(--text-secondary)">{STATE_HINT[entry.state]}</p>
              <p className="mt-2 text-(--text-secondary)">
                Mã vận đơn nội bộ: <code className="font-mono break-all">{entry.shipment_id}</code>
              </p>
            </div>
            <div>
              <p className="font-semibold">Bảng kê của hãng ({entry.statement_count})</p>
              {entry.statement_reports.length === 0 ? (
                <p className="text-(--text-secondary)">Chưa có bảng kê nào báo vận đơn này.</p>
              ) : (
                <table className="mt-1 w-full">
                  <caption className="sr-only">Số COD từng bảng kê báo cho vận đơn</caption>
                  <thead>
                    <tr className="text-left text-(--text-secondary)">
                      <th scope="col">Bảng kê</th>
                      <th scope="col" className="text-right">
                        COD hãng báo
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {entry.statement_reports.map((report) => (
                      <tr key={report.statement_id}>
                        <td>
                          <code className="font-mono break-all">{report.statement_id}</code>
                        </td>
                        <td className="text-right">
                          <Money amount={report.carrier_reported_cod_vnd} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </td>
      </tr>
    </>
  );
}
