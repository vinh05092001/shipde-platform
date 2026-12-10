'use client';

import React, { useId, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { CodLedgerBankLeg, CodLedgerEntry } from '@shipde/contracts';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import {
  BANK_STATUS_BADGE,
  CARRIER_LABEL,
  STATE_BADGE,
  STATE_HINT,
  formatTimestamp,
} from './labels';

export const LEDGER_COLUMNS = 8;

const BADGE_TONE: Record<string, StatusTone> = {
  'badge-ok': 'ok',
  'badge-warn': 'warn',
  'badge-risk': 'risk',
  'badge-info': 'info',
};

const CELL = 'min-w-0 xl:px-2 xl:py-3';
const AMOUNT_CELL = CELL + ' text-right';

function MobileLabel({ children }: { children: React.ReactNode }) {
  return (
    <span aria-hidden="true" className="block truncate text-meta text-(--text-secondary) xl:hidden">
      {children}
    </span>
  );
}

function CellValue({ text, mono }: { text: string; mono?: boolean }) {
  return (
    <span className={`block truncate ${mono ? 'font-mono' : ''}`} title={text}>
      {text}
    </span>
  );
}

export function LedgerAmount({ amount, showSign }: { amount: number; showSign?: boolean }) {
  const sign = amount < 0 ? '- ' : showSign && amount > 0 ? '+ ' : '';
  const text = sign + Math.abs(amount).toLocaleString('vi-VN') + ' đ';
  return (
    <span
      className={`block truncate font-mono font-semibold tabular-nums ${amount < 0 ? 'text-(--status-risk-text)' : 'text-(--text-primary)'}`}
      title={text}
    >
      {text}
    </span>
  );
}

function NoAmount({ label }: { label: string }) {
  return (
    <span className="text-(--text-muted)">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** One delivered COD shipment, with the bank leg kept separate from the carrier report. */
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
  const toggleLabel = `${open ? 'Ẩn chi tiết' : 'Xem chi tiết'} vận đơn ${entry.tracking_code}`;
  return (
    <>
      <tr
        role="row"
        data-testid={`ledger-row-${entry.shipment_id}`}
        className="grid min-w-0 grid-cols-2 items-start gap-x-4 gap-y-2 border-b border-(--border-subtle) p-3 xl:table-row"
      >
        <td role="cell" className={CELL}>
          <MobileLabel>Mã vận đơn</MobileLabel>
          <CellValue text={entry.tracking_code} mono />
        </td>
        <td role="cell" className={CELL}>
          <MobileLabel>Mã đơn</MobileLabel>
          <CellValue text={entry.order_code} mono />
        </td>
        <td role="cell" className={CELL}>
          <MobileLabel>Hãng vận chuyển</MobileLabel>
          <CellValue text={CARRIER_LABEL[entry.carrier_code]} />
        </td>
        <td role="cell" className={CELL + ' tabular-nums'}>
          <MobileLabel>Giao lúc</MobileLabel>
          <CellValue text={formatTimestamp(entry.delivered_at)} />
        </td>
        <td role="cell" className={AMOUNT_CELL}>
          <MobileLabel>COD dự kiến</MobileLabel>
          <LedgerAmount amount={entry.expected_cod_vnd} />
        </td>
        <td role="cell" className={AMOUNT_CELL}>
          <MobileLabel>COD hãng báo</MobileLabel>
          {entry.carrier_reported_cod_vnd === null ? (
            <NoAmount label={multiple ? 'Xem từng bảng kê' : 'Hãng chưa báo'} />
          ) : (
            <LedgerAmount amount={entry.carrier_reported_cod_vnd} />
          )}
        </td>
        <td role="cell" className={AMOUNT_CELL}>
          <MobileLabel>Chênh lệch</MobileLabel>
          {entry.difference_vnd === null ? (
            <NoAmount label="Chưa tính chênh lệch" />
          ) : (
            <LedgerAmount amount={entry.difference_vnd} showSign />
          )}
        </td>
        {showBankColumn && (
          <td role="cell" className={AMOUNT_CELL} data-testid={`ledger-bank-${entry.shipment_id}`}>
            {bankLeg && bankBadge ? (
              <>
                {bankLeg.bank_received_cod_vnd !== null ? (
                  <LedgerAmount amount={bankLeg.bank_received_cod_vnd} />
                ) : (
                  <NoAmount label={bankBadge.label} />
                )}
                <StatusBadge
                  className="min-w-0 max-w-full overflow-hidden text-ellipsis"
                  tone={BADGE_TONE[bankBadge.className] ?? 'neutral'}
                  label={bankBadge.label}
                  title={bankBadge.label}
                />
              </>
            ) : (
              <>
                <MobileLabel>Tiền về ngân hàng</MobileLabel>
                <NoAmount label="Chưa có thông tin ngân hàng" />
              </>
            )}
          </td>
        )}
        <td role="cell" className={CELL}>
          <div className="flex min-w-0 items-center justify-between gap-1">
            <StatusBadge
              className="min-w-0 max-w-full overflow-hidden text-ellipsis"
              tone={BADGE_TONE[state.className] ?? 'neutral'}
              label={state.label}
              title={state.label}
            />
            <button
              type="button"
              className="btn-secondary shrink-0 px-2"
              aria-label={toggleLabel}
              title={toggleLabel}
              aria-expanded={open}
              aria-controls={detailId}
              onClick={() => setOpen((value) => !value)}
            >
              {open ? (
                <ChevronUp size={16} aria-hidden="true" />
              ) : (
                <ChevronDown size={16} aria-hidden="true" />
              )}
            </button>
          </div>
        </td>
      </tr>
      <tr
        role="row"
        id={detailId}
        hidden={!open}
        data-testid={`ledger-detail-${entry.shipment_id}`}
        className={open ? 'block xl:table-row' : 'hidden'}
      >
        <td role="cell" colSpan={colSpan} className="block bg-(--bg-subtle) p-3 xl:table-cell">
          <div className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <p className="font-semibold">{state.label}</p>
              <p className="text-(--text-secondary)">{STATE_HINT[entry.state]}</p>
              {bankLeg && bankBadge && (
                <div className="mt-2 space-y-1 border-t border-(--border-subtle) pt-2">
                  <p className="font-semibold">Tiền về ngân hàng: {bankBadge.label}</p>
                  {bankLeg.bank_batch ? (
                    <dl className="grid min-w-0 grid-cols-2 gap-1 text-meta text-(--text-secondary)">
                      <dt>Mã lô</dt>
                      <dd className="text-right">
                        <CellValue text={bankLeg.bank_batch.batch_ref} mono />
                      </dd>
                      <dt>Giá trị ròng lô</dt>
                      <dd>
                        <LedgerAmount amount={bankLeg.bank_batch.net_vnd} />
                      </dd>
                      <dt>Đã phân bổ</dt>
                      <dd>
                        <LedgerAmount amount={bankLeg.bank_batch.allocated_vnd} />
                      </dd>
                    </dl>
                  ) : (
                    <p className="text-meta text-(--text-secondary)">
                      Không có dữ liệu lô chuyển khoản (hoặc vượt phạm vi tài khoản hãng).
                    </p>
                  )}
                  {bankLeg.bank_batch?.pending_statement_import_id && (
                    <p className="text-meta text-(--text-secondary)">
                      Có phiên bản bảng kê mới chờ điều chỉnh. Số liệu chỉ thay đổi sau khi mở lại
                      kỳ đối soát.
                    </p>
                  )}
                </div>
              )}
            </div>
            <div className="min-w-0">
              <p className="font-semibold">Bảng kê của hãng ({entry.statement_count})</p>
              {entry.statement_reports.length === 0 ? (
                <p className="text-(--text-secondary)">Chưa có bảng kê nào báo vận đơn này.</p>
              ) : (
                <ol className="mt-1 space-y-1">
                  {entry.statement_reports.map((report, index) => (
                    <li key={report.statement_id} className="flex min-w-0 justify-between gap-2">
                      <span>Bảng kê {index + 1}</span>
                      <LedgerAmount amount={report.carrier_reported_cod_vnd} />
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <details className="text-meta text-(--text-muted) sm:col-span-2">
              <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
              <p>
                Mã vận đơn nội bộ: <code className="break-all">{entry.shipment_id}</code>
              </p>
              {entry.statement_reports.map((report, index) => (
                <p key={report.statement_id}>
                  Bảng kê {index + 1}: <code className="break-all">{report.statement_id}</code>
                </p>
              ))}
            </details>
          </div>
        </td>
      </tr>
    </>
  );
}
