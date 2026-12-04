'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ForbiddenPanel } from '@/components/notifications/StatePanels';
import { RISK, WARN } from '../shipment-drafts/DraftOutcome';
import { MatchError } from '../waybill-matching/api';
import { type LateCheckOutcome, parseReferenceHours, runLateCheck } from './api';
import { LateCheckResult, Lookup } from './LateCheckResult';
import { FAILURE_TEXT, REFERENCE_ERROR, RETRYABLE } from './labels';

type Phase =
  | { kind: 'ready' }
  | { kind: 'pending'; reference: number }
  | { kind: 'done'; outcome: LateCheckOutcome }
  | { kind: 'failed'; error: MatchError; reference: number };

/** SCR-AUD-01 late-delivery check of one staged import (FEAT-AUD-06 Slice B, D11–D15). */
export function LateDeliveryPanel(props: {
  importId: string;
  token: string;
  onExpired: () => void;
}) {
  const { importId, token, onExpired } = props;
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'ready' });
  const busy = useRef(false);
  const alive = useRef<AbortController | null>(null);
  useEffect(() => () => alive.current?.abort(), []);

  // D15: one click is one request; a retry resends the same reference, stored once per reference.
  const run = useCallback(
    (reference: number) => {
      if (busy.current) return;
      busy.current = true;
      const controller = new AbortController();
      alive.current = controller;
      setPhase({ kind: 'pending', reference });
      const onStatus = (status: number) => status === 401 && onExpired();
      runLateCheck(token, importId, reference, onStatus, controller.signal).then(
        (outcome) => {
          busy.current = false;
          if (!controller.signal.aborted) setPhase({ kind: 'done', outcome });
        },
        (caught: unknown) => {
          busy.current = false;
          if (controller.signal.aborted) return;
          const error = caught instanceof MatchError ? caught : new MatchError('unknown', null);
          setPhase({ kind: 'failed', error, reference });
        }
      );
    },
    [token, importId, onExpired]
  );

  // D12: nothing is sent until the field holds a valid reference.
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const reference = parseReferenceHours(text);
    setInvalid(reference === null);
    if (reference !== null) run(reference);
  };

  if (phase.kind === 'failed' && phase.error.kind === 'forbidden')
    return (
      <ForbiddenPanel
        message={FAILURE_TEXT.forbidden}
        correlationId={phase.error.correlationId}
        links={[{ href: '/', label: 'Về trang tổng quan' }]}
      />
    );
  const pending = phase.kind === 'pending';
  const failed = phase.kind === 'failed' ? phase : null;
  return (
    <section className="space-y-4">
      <p className="text-sm text-[var(--text-secondary)]">
        So thời gian vận chuyển theo hành trình (từ lần đầu đang vận chuyển đến lần đầu giao thành
        công) của từng dòng bảng kê với một mốc tham chiếu do bạn nhập. Chưa có chính sách giao hàng
        được duyệt, nên mốc này chỉ để sàng lọc. Mỗi mốc chỉ được kiểm tra một lần; lần sau sẽ hiện
        kết quả đã lưu.
      </p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit} noValidate>
        <div>
          <label htmlFor="late-reference" className="block text-sm font-medium">
            Mốc tham chiếu (giờ)
          </label>
          <input
            id="late-reference"
            data-testid="late-reference"
            className="modern-input w-32"
            inputMode="numeric"
            autoComplete="off"
            value={text}
            aria-invalid={invalid}
            aria-describedby={invalid ? 'late-reference-error' : undefined}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <button
          type="submit"
          className="btn-primary"
          data-testid="late-run"
          disabled={pending}
          aria-busy={pending}
        >
          Kiểm tra giao trễ
        </button>
      </form>
      {invalid && (
        <p id="late-reference-error" role="alert" className="text-sm" data-testid="late-invalid">
          {REFERENCE_ERROR}
        </p>
      )}
      {pending && (
        <p role="status" data-testid="late-pending" className="text-sm">
          Đang kiểm tra giao trễ với mốc {phase.reference} giờ…
        </p>
      )}
      {failed && (
        <div
          role="alert"
          className={failed.error.kind === 'unknown' ? RISK : WARN}
          data-testid={`late-error-${failed.error.kind}`}
        >
          <p>{FAILURE_TEXT[failed.error.kind]}</p>
          <Lookup id={failed.error.correlationId} />
          {RETRYABLE.includes(failed.error.kind) && (
            <button
              type="button"
              className="btn-secondary mt-2"
              data-testid="late-retry"
              onClick={() => run(failed.reference)}
            >
              Thử lại với mốc {failed.reference} giờ
            </button>
          )}
        </div>
      )}
      {phase.kind === 'done' && <LateCheckResult outcome={phase.outcome} />}
    </section>
  );
}
