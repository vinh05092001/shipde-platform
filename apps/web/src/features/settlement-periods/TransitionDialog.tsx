'use client';

import type { SettlementPeriod } from '@shipde/contracts';
import React, { useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { failureText, formatDate, REASON_LABEL } from './labels';
import {
  type Command,
  type HeldKey,
  keepsKey,
  keyFor,
  noteProblem,
  PeriodError,
  REASONS,
  type ReopenReason,
  reloadsList,
  sendCommand,
} from './period-api';

type Outcome = { period: SettlementPeriod; correlationId: string | null };

/**
 * D14–D17: the close or reopen dialog for one period. A modal `<dialog>`; the command is sent only
 * from its confirm button, with one held Idempotency-Key per identical command.
 */
export function TransitionDialog(props: {
  token: string;
  period: SettlementPeriod;
  onDone: (outcome: Outcome) => void;
  onStale: () => void;
  onSession: () => void;
  onClose: () => void;
}) {
  const { token, period, onDone, onStale, onSession, onClose } = props;
  const reopen = period.status === 'CLOSED';
  const ref = useRef<HTMLDialogElement>(null);
  const held = useRef<HeldKey | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [reason, setReason] = useState<ReopenReason | ''>('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<PeriodError | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = 'hidden';
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      abort.current?.abort();
      dialog?.close();
      root.style.overflow = overflow;
    };
  }, []);

  const submit = async () => {
    if (busy) return;
    let command: Command = { action: 'close' };
    if (reopen) {
      const invalid = reason === '' ? 'Lý do: chọn một lý do.' : noteProblem(note);
      setProblem(invalid);
      if (invalid || reason === '') return;
      command = { action: 'reopen', reason, note };
    }
    held.current = keyFor(held.current, command);
    abort.current = new AbortController();
    setBusy(true);
    setFailure(null);
    try {
      const outcome = await sendCommand(
        token,
        period.id,
        command,
        held.current.key,
        abort.current.signal
      );
      held.current = null;
      onDone(outcome);
    } catch (caught) {
      if (abort.current.signal.aborted) return;
      const error = caught instanceof PeriodError ? caught : new PeriodError('unavailable', null);
      if (!keepsKey(error.kind)) held.current = null;
      // D16: a 401 ends the session; the page remounts on the sign-in panel.
      if (error.kind === 'session') return onSession();
      if (reloadsList(error.kind)) onStale();
      setFailure(error);
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby="period-dialog-title"
      data-testid="period-dialog"
      // Escape cannot drop a command in flight; closing after an unknown outcome re-reads the list.
      onCancel={(e) => busy && e.preventDefault()}
      onClose={() => {
        if (held.current) onStale();
        onClose();
      }}
      className="modern-card m-auto max-h-11/12 w-11/12 max-w-md space-y-4 overflow-y-auto overscroll-contain p-4 backdrop:bg-black/40 sm:p-6"
    >
      <DialogBody
        period={period}
        reason={reason}
        note={note}
        problem={problem}
        failure={failure}
        busy={busy}
        onReason={(value) => setReason(value)}
        onNote={(value) => setNote(value)}
        onSubmit={() => void submit()}
        onCancel={() => ref.current?.close()}
      />
    </dialog>
  );
}

/** The dialog content; stateless so every state renders the same way in tests. */
export function DialogBody(props: {
  period: SettlementPeriod;
  reason: ReopenReason | '';
  note: string;
  problem: string | null;
  failure: PeriodError | null;
  busy: boolean;
  onReason: (reason: ReopenReason | '') => void;
  onNote: (note: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const { period, failure, busy } = props;
  const reopen = period.status === 'CLOSED';
  const range = `${formatDate(period.period_start)} – ${formatDate(period.period_end)}`;
  const retry = failure !== null && keepsKey(failure.kind);
  const settled = failure !== null && reloadsList(failure.kind);
  return (
    <>
      <h2 id="period-dialog-title" className="text-base font-semibold">
        {reopen ? 'Mở lại kỳ đối soát' : 'Đóng kỳ đối soát'} {range}
      </h2>
      <p className="text-sm text-(--text-secondary)">
        {reopen
          ? 'Mở lại cần lý do và ghi chú; lịch sử đóng và mở lại được lưu lại.'
          : 'Sau khi đóng, phạm vi của kỳ không thay đổi nữa. Muốn sửa phải có người duyệt tài chính mở lại kèm lý do.'}
      </p>
      {reopen && (
        <div className="space-y-3">
          <label className="block text-sm">
            Lý do
            <select
              className="modern-input mt-1 block h-10 w-full rounded-md px-3"
              value={props.reason}
              disabled={busy}
              onChange={(e) => props.onReason(e.target.value as ReopenReason | '')}
            >
              <option value="">Chọn lý do</option>
              {REASONS.map((code) => (
                <option key={code} value={code}>
                  {REASON_LABEL[code]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            Ghi chú (tối đa 500 ký tự)
            <textarea
              className="modern-input mt-1 block w-full rounded-md p-3"
              rows={3}
              value={props.note}
              disabled={busy}
              aria-invalid={props.problem !== null}
              onChange={(e) => props.onNote(e.target.value)}
            />
          </label>
        </div>
      )}
      {props.problem && (
        <p role="alert" data-testid="period-problem" className="text-sm text-(--status-risk-text)">
          {props.problem}
        </p>
      )}
      {failure && (
        <div
          role="alert"
          data-testid={`period-failure-${failure.kind}`}
          className="space-y-1 text-sm"
        >
          <p>{failureText(failure.kind, reopen)}</p>
          <CorrelationId value={failure.correlationId} disclosure />
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-secondary" disabled={busy} onClick={props.onCancel}>
          {settled ? 'Đóng' : 'Quay lại'}
        </button>
        {!settled && (
          <button type="button" className="btn-primary" disabled={busy} onClick={props.onSubmit}>
            {busy ? 'Đang gửi…' : retry ? 'Thử lại' : reopen ? 'Mở lại kỳ' : 'Đóng kỳ'}
          </button>
        )}
      </div>
    </>
  );
}
