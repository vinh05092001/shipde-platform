'use client';

import type { StatementWaybillMatchLine } from '@shipde/contracts';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RISK, WARN } from '../shipment-drafts/DraftOutcome';
import { MatchError } from './api';
import { LINE_FAILURE_TEXT, LINE_RETRYABLE, REASON_TEXT, RULE_TEXT, STATUS_TEXT } from './labels';
import { fetchMatchLines } from './lines-api';

/** The page to read next: the first (no cursor) or the one after the last row shown. */
type Next = { cursor: string | null; after: number };

function Shipment({ line }: { line: StatementWaybillMatchLine }) {
  if (line.shipment_id) return <span className="font-mono break-all">{line.shipment_id}</span>;
  if (!line.shipment_in_scope)
    return <span className="text-[var(--text-secondary)]">Ngoài phạm vi của bạn</span>;
  return <span className="text-[var(--text-secondary)]">—</span>;
}

/** FEAT-MAT-01 C1 (D22, D23): the stored result of every statement line, read page by page. */
export function MatchLines(props: { importId: string; token: string; onExpired: () => void }) {
  const { importId, token, onExpired } = props;
  const [rows, setRows] = useState<StatementWaybillMatchLine[] | null>(null);
  const [next, setNext] = useState<Next | null>({ cursor: null, after: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<MatchError | null>(null);
  const busy = useRef(false);
  const alive = useRef<AbortController | null>(null);
  useEffect(() => () => alive.current?.abort(), []);

  // One click is one request; a retry reads the same page again and keeps the rows already shown.
  const load = useCallback(() => {
    if (busy.current || !next) return;
    busy.current = true;
    const controller = new AbortController();
    alive.current = controller;
    setLoading(true);
    setError(null);
    const onStatus = (status: number) => status === 401 && onExpired();
    fetchMatchLines(token, importId, next, onStatus, controller.signal).then(
      (page) => {
        busy.current = false;
        if (controller.signal.aborted) return;
        setLoading(false);
        setRows((shown) => [...(shown ?? []), ...page.items]);
        const last = page.items.at(-1);
        setNext(
          page.next_cursor && last ? { cursor: page.next_cursor, after: last.row_number } : null
        );
      },
      (caught: unknown) => {
        busy.current = false;
        if (controller.signal.aborted) return;
        setLoading(false);
        setError(caught instanceof MatchError ? caught : new MatchError('unknown', null));
      }
    );
  }, [token, importId, onExpired, next]);

  const retry = error !== null && LINE_RETRYABLE.includes(error.kind);
  const label = error ? 'Thử lại' : rows ? 'Tải thêm dòng' : 'Xem kết quả từng dòng';
  return (
    <section aria-labelledby="match-lines-heading" className="space-y-3" data-testid="match-lines">
      <h2 id="match-lines-heading" className="font-semibold">
        Kết quả từng dòng
      </h2>
      {rows && rows.length === 0 && (
        <p data-testid="match-lines-empty">Bảng kê chưa có kết quả khớp từng dòng.</p>
      )}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm" data-testid="match-lines-table">
            <thead>
              <tr>
                <th scope="col">Dòng</th>
                <th scope="col">Mã vận đơn</th>
                <th scope="col">Kết quả</th>
                <th scope="col">Quy tắc</th>
                <th scope="col">Lý do</th>
                <th scope="col">Vận đơn khớp</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((line) => (
                <tr key={line.row_number} data-testid={`match-line-${line.row_number}`}>
                  <td>{line.row_number}</td>
                  <td className="font-mono break-all">{line.waybill}</td>
                  <td>{STATUS_TEXT[line.status].label}</td>
                  <td>{RULE_TEXT[line.rule]}</td>
                  <td>{line.reason ? REASON_TEXT[line.reason] : '—'}</td>
                  <td>
                    <Shipment line={line} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className={error.kind === 'unknown' ? RISK : WARN}
          data-testid={`match-lines-error-${error.kind}`}
        >
          <p>{LINE_FAILURE_TEXT[error.kind]}</p>
          {error.correlationId && error.kind !== 'expired' && (
            <p className="text-xs">
              Mã tra cứu: <span className="font-mono break-all">{error.correlationId}</span>
            </p>
          )}
        </div>
      )}
      {next && (!error || retry) && (
        <button
          type="button"
          className="btn-secondary"
          data-testid="match-lines-load"
          disabled={loading}
          aria-busy={loading}
          onClick={load}
        >
          {label}
        </button>
      )}
      {loading && (
        <p role="status" data-testid="match-lines-pending" className="text-sm">
          Đang tải kết quả từng dòng…
        </p>
      )}
    </section>
  );
}
