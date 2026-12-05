'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ForbiddenPanel } from '@/components/notifications/StatePanels';
import { RISK, WARN } from '../shipment-drafts/DraftOutcome';
import { runWeightCheck, WeightCheckError, type WeightCheckOutcome } from './api';
import { FAILURE_TEXT, RETRYABLE } from './labels';
import { Lookup, WeightCheckResult } from './WeightCheckResult';

type Phase =
  | { kind: 'ready' }
  | { kind: 'pending' }
  | { kind: 'done'; outcome: WeightCheckOutcome }
  | { kind: 'failed'; error: WeightCheckError };

/** SCR-AUD-01 weight findings of one statement (FEAT-AUD-04 Slice B, D10–D14). */
export function WeightFindingsPanel(props: {
  importId: string;
  token: string;
  onExpired: () => void;
}) {
  const { importId, token, onExpired } = props;
  const [phase, setPhase] = useState<Phase>({ kind: 'ready' });
  const busy = useRef(false);
  const alive = useRef<AbortController | null>(null);
  useEffect(() => () => alive.current?.abort(), []);

  // D10: never on load; one click is one request, and a retry resends the same stored-once POST.
  const run = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    const controller = new AbortController();
    alive.current = controller;
    setPhase({ kind: 'pending' });
    const onStatus = (status: number) => status === 401 && onExpired();
    runWeightCheck(token, importId, onStatus, controller.signal).then(
      (outcome) => {
        busy.current = false;
        if (!controller.signal.aborted) setPhase({ kind: 'done', outcome });
      },
      (caught: unknown) => {
        busy.current = false;
        if (controller.signal.aborted) return;
        const error =
          caught instanceof WeightCheckError ? caught : new WeightCheckError('unknown', null);
        setPhase({ kind: 'failed', error });
      }
    );
  }, [token, importId, onExpired]);

  if (phase.kind === 'done') return <WeightCheckResult outcome={phase.outcome} />;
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
        So cân nặng hãng tính trên từng dòng bảng kê với cân nặng shop khai của vận đơn cùng tài
        khoản hãng. Mỗi bảng kê chỉ được kiểm tra một lần; lần sau sẽ hiện kết quả đã lưu.
      </p>
      {error && (
        <div
          role="alert"
          className={error.kind === 'unknown' ? RISK : WARN}
          data-testid={`weight-error-${error.kind}`}
        >
          <p>{FAILURE_TEXT[error.kind]}</p>
          <Lookup id={error.correlationId} />
        </div>
      )}
      {(!error || retry) && (
        <button
          type="button"
          className="btn-primary"
          data-testid="weight-run"
          disabled={pending}
          aria-busy={pending}
          onClick={run}
        >
          {retry ? 'Thử lại' : 'Kiểm tra cân nặng'}
        </button>
      )}
      {pending && (
        <p role="status" data-testid="weight-pending" className="text-sm">
          Đang kiểm tra cân nặng của bảng kê…
        </p>
      )}
    </section>
  );
}
