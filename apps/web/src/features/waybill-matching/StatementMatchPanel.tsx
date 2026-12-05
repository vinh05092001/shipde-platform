'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ForbiddenPanel } from '@/components/notifications/StatePanels';
import { OK, RISK, WARN } from '../shipment-drafts/DraftOutcome';
import { formatDateTime } from '../shipment-drafts/date-time';
import { MATCH_STATUSES, MatchError, runStatementMatch, type MatchOutcome } from './api';
import { FAILURE_TEXT, RETRYABLE, STATUS_TEXT } from './labels';
import { MatchLines } from './MatchLines';

type Phase =
  | { kind: 'ready' }
  | { kind: 'pending' }
  | { kind: 'done'; outcome: MatchOutcome }
  | { kind: 'failed'; error: MatchError };

function Lookup({ id }: { id: string | null }) {
  return id ? (
    <p className="text-xs">
      Mã tra cứu: <span className="font-mono break-all">{id}</span>
    </p>
  ) : null;
}

function Result({ outcome }: { outcome: MatchOutcome }) {
  const { match, created, correlationId } = outcome;
  const review = match.counts.NO_MATCH + match.counts.AMBIGUOUS;
  const at = formatDateTime(match.matched_at) ?? match.matched_at;
  return (
    <section
      aria-labelledby="match-result-heading"
      className="space-y-3"
      data-testid="match-result"
    >
      <div role="status" className={OK}>
        <h2 id="match-result-heading" className="font-semibold">
          {created ? 'Đã khớp vận đơn cho bảng kê' : 'Bảng kê đã được khớp trước đó'}
        </h2>
        <p data-testid="match-when">
          {created
            ? `Vừa khớp ${match.line_count} dòng lúc ${at}.`
            : `Kết quả đã lưu từ lần khớp lúc ${at}; hệ thống không khớp lại.`}
        </p>
        <Lookup id={correlationId} />
      </div>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <div className="modern-card p-4" data-testid="match-count-LINES">
          <dt className="text-sm text-[var(--text-secondary)]">Số dòng bảng kê</dt>
          <dd className="text-2xl font-semibold">{match.line_count}</dd>
        </div>
        {MATCH_STATUSES.map((status) => (
          <div key={status} className="modern-card p-4" data-testid={`match-count-${status}`}>
            <dt className="text-sm text-[var(--text-secondary)]">{STATUS_TEXT[status].label}</dt>
            <dd className="text-2xl font-semibold">{match.counts[status]}</dd>
            <dd className="text-xs text-[var(--text-secondary)]">{STATUS_TEXT[status].hint}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-[var(--text-secondary)]">
        Quy tắc: cùng tài khoản hãng và cùng mã vận đơn sau chuẩn hoá phiên bản{' '}
        {match.normalization_version}.
      </p>
      {match.counts.MATCHED === 0 && (
        <p className={WARN} data-testid="match-none">
          Không dòng nào khớp được vận đơn của tài khoản hãng này. Hãy kiểm tra bảng kê có đúng tài
          khoản hãng không.
        </p>
      )}
      {review > 0 && (
        <p className={WARN} data-testid="match-review">
          {review} dòng chưa khớp được một vận đơn duy nhất và cần kiểm tra thủ công.
        </p>
      )}
    </section>
  );
}

/** SCR-IMPORT-01 per-statement waybill match (FEAT-MAT-01 Slice B, D15–D18). */
export function StatementMatchPanel(props: {
  importId: string;
  token: string;
  onExpired: () => void;
}) {
  const { importId, token, onExpired } = props;
  const [phase, setPhase] = useState<Phase>({ kind: 'ready' });
  const busy = useRef(false);
  const alive = useRef<AbortController | null>(null);
  useEffect(() => () => alive.current?.abort(), []);

  // D15: one click is one request; every retry resends the same idempotent POST.
  const run = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    const controller = new AbortController();
    alive.current = controller;
    setPhase({ kind: 'pending' });
    const onStatus = (status: number) => status === 401 && onExpired();
    runStatementMatch(token, importId, onStatus, controller.signal).then(
      (outcome) => {
        busy.current = false;
        if (!controller.signal.aborted) setPhase({ kind: 'done', outcome });
      },
      (caught: unknown) => {
        busy.current = false;
        if (controller.signal.aborted) return;
        const error = caught instanceof MatchError ? caught : new MatchError('unknown', null);
        setPhase({ kind: 'failed', error });
      }
    );
  }, [token, importId, onExpired]);

  if (phase.kind === 'done')
    return (
      <div className="space-y-6">
        <Result outcome={phase.outcome} />
        <MatchLines importId={importId} token={token} onExpired={onExpired} />
      </div>
    );
  if (phase.kind === 'failed' && phase.error.kind === 'forbidden')
    return (
      <ForbiddenPanel
        message={FAILURE_TEXT.forbidden}
        correlationId={phase.error.correlationId}
        links={[{ href: '/', label: 'Về trang tổng quan' }]}
      />
    );
  const pending = phase.kind === 'pending';
  const error = phase.kind === 'failed' ? phase.error : null;
  const retry = error !== null && RETRYABLE.includes(error.kind);
  return (
    <section className="space-y-3">
      <p className="text-sm text-[var(--text-secondary)]">
        Khớp từng dòng của bảng kê với vận đơn cùng tài khoản hãng và cùng mã vận đơn. Mỗi bảng kê
        chỉ được khớp một lần; lần sau sẽ hiện kết quả đã lưu.
      </p>
      {error && (
        <div
          role="alert"
          className={error.kind === 'unknown' ? RISK : WARN}
          data-testid={`match-error-${error.kind}`}
        >
          <p>{FAILURE_TEXT[error.kind]}</p>
          <Lookup id={error.correlationId} />
        </div>
      )}
      {(!error || retry) && (
        <button
          type="button"
          className="btn-primary"
          data-testid="match-run"
          disabled={pending}
          aria-busy={pending}
          onClick={run}
        >
          {retry ? 'Thử lại' : 'Khớp vận đơn'}
        </button>
      )}
      {pending && (
        <p role="status" data-testid="match-pending" className="text-sm">
          Đang khớp vận đơn của bảng kê…
        </p>
      )}
    </section>
  );
}
