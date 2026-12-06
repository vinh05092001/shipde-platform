'use client';

import React, { useId, useState } from 'react';
import type { CodLedgerBankLeg, CodLedgerEntry } from '@shipde/contracts';
import { Money } from '@/components/ui/OperationalComponents';
import {
  BANK_STATUS_BADGE,
  CARRIER_LABEL,
  STATE_BADGE,
  STATE_HINT,
  formatTimestamp,
} from './labels';

export const LEDGER_COLUMNS = 8;

function NoAmount({ label }: { label: string }) {
  return (
    <span className="text-(--text-muted)">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** One delivered COD shipment: expected against carrier-reported COD, optional bank leg, and drill-down. */
export function CodLedgerRow({
  entry,
  bankLeg,
  showBankColumn = false,
}: {
  entry: CodLedgerEntry;
  bankLeg?: CodLedgerBankLeg;
  showBankColumn?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const state = STATE_BADGE[entry.state];
  const multiple = entry.state === 'MULTIPLE_STATEMENTS';
  const colSpan = showBankColumn ? LEDGER_COLUMNS + 1 : LEDGER_COLUMNS;
  const bankBadge = bankLeg ? BANK_STATUS_BADGE[bankLeg.bank_status] : null;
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
        {showBankColumn && (
          <td className="text-right" data-testid={`ledger-bank-${entry.shipment_id}`}>
            {bankLeg && bankBadge ? (
              <div className="flex flex-col items-end gap-1">
                {bankLeg.bank_received_cod_vnd !== null ? (
                  <Money amount={bankLeg.bank_received_cod_vnd} />
                ) : (
                  <NoAmount label={bankBadge.label} />
                )}
                <span className={`rounded px-2 py-0.5 text-xs ${bankBadge.className}`}>
                  {bankBadge.label}
                </span>
              </div>
            ) : (
              <NoAmount label="Chưa có thông tin ngân hàng" />
            )}
          </td>
        )}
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
        <td colSpan={colSpan} className="bg-(--bg-subtle)">
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <p className="font-semibold">{state.label}</p>
              <p className="text-(--text-secondary)">{STATE_HINT[entry.state]}</p>
              <p className="mt-2 text-(--text-secondary)">
                Mã vận đơn nội bộ: <code className="font-mono break-all">{entry.shipment_id}</code>
              </p>
              {bankLeg && bankBadge && (
                <div className="mt-2 space-y-1 border-t border-(--border-subtle) pt-2">
                  <p className="font-semibold">Tiền về ngân hàng: {bankBadge.label}</p>
                  {bankLeg.bank_batch ? (
                    <p className="text-xs text-(--text-secondary) tabular-nums">
                      Lô <code className="font-mono">{bankLeg.bank_batch.batch_ref}</code> · Giá trị
                      ròng lô: <Money amount={bankLeg.bank_batch.net_vnd} /> · Đã phân bổ:{' '}
                      <Money amount={bankLeg.bank_batch.allocated_vnd} />
                    </p>
                  ) : (
                    <p className="text-xs text-(--text-secondary)">
                      Không có dữ liệu lô chuyển khoản (hoặc vượt phạm vi tài khoản hãng).
                    </p>
                  )}
                </div>
              )}
            </div>
            <div>
              <p className="font-semibold">Bảng kê của hãng ({entry.statement_count})</p>
              {entry.statement_reports.length === 0 ? (
                <p className="text-(--text-secondary)">Chưa có bảng kê nào báo vận đơn này.</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {entry.statement_reports.map((report) => (
                    <li key={report.statement_id} className="flex flex-wrap justify-between gap-2">
                      <code className="font-mono break-all">{report.statement_id}</code>
                      <Money amount={report.carrier_reported_cod_vnd} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </td>
      </tr>
    </>
  );
}
