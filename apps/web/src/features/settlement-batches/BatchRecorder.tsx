'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Landmark, Truck } from 'lucide-react';
import type { SettlementBatch, SettlementPeriod } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { type BatchCommand, sendBatchCommand } from './batch-write-api';
import { RecordForm, type RecordTarget } from './RecordForms';
import { ACTION_TITLE, DONE_TEXT, UNKNOWN_TEXT } from './record-labels';
import { type RecorderView, settle } from './record-state';
import { SettlementBatchesScreen } from './SettlementBatchesScreen';

/** Row buttons (D12): the transfer only while the carrier has not reported; the bank total always. */
export function RowRecordButtons(props: {
  batch: SettlementBatch;
  busy: boolean;
  onOpen: (kind: 'transfer' | 'bank') => void;
}) {
  const { batch, busy, onOpen } = props;
  const name = (kind: 'transfer' | 'bank') =>
    `${ACTION_TITLE[kind]} cho lô ${batch.external_batch_ref}`;
  return (
    <>
      {batch.carrier_transfer_status === 'NOT_REPORTED' && (
        <button
          type="button"
          className="btn-secondary size-11 justify-center p-0!"
          aria-label={name('transfer')}
          title={ACTION_TITLE.transfer}
          disabled={busy}
          onClick={() => onOpen('transfer')}
        >
          <Truck aria-hidden="true" size={16} />
        </button>
      )}
      <button
        type="button"
        className="btn-secondary size-11 justify-center p-0!"
        aria-label={name('bank')}
        title={ACTION_TITLE.bank}
        disabled={busy}
        onClick={() => onOpen('bank')}
      >
        <Landmark aria-hidden="true" size={16} />
      </button>
    </>
  );
}

/** The last command's state: fixed text and the lookup code (D14); nothing after a 401 (D15). */
export function RecordNotice({ view }: { view: RecorderView }) {
  const done = view.phase === 'done';
  const receipt = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // The submitting control may have unmounted. Preserve focus if the user moved elsewhere.
    if (done && document.activeElement === document.body) receipt.current?.focus();
  }, [done]);

  if (view.phase === 'idle') return null;
  if (view.phase === 'sending')
    return (
      <p role="status" data-testid="record-sending" className="text-sm">
        Đang gửi…
      </p>
    );
  const text = done ? DONE_TEXT[view.kind] : view.phase === 'unknown' ? UNKNOWN_TEXT : view.text;
  return (
    <div
      ref={done ? receipt : undefined}
      role={done ? 'status' : 'alert'}
      tabIndex={done ? -1 : undefined}
      data-testid={`record-${view.phase}`}
      className="scroll-mt-24 space-y-1 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
    >
      <p>{text}</p>
      {view.phase === 'failed' && view.fieldText && <p>{view.fieldText}</p>}
      <CorrelationId disclosure value={view.correlationId} />
    </div>
  );
}

type State = { periodId: string; view: RecorderView; target: RecordTarget | null; form: number };
const IDLE: RecorderView = { phase: 'idle' };

/**
 * SCR-BATCH-01 with the FEAT-BAT-02 Slice B record actions plugged into the FEAT-BAT-01 B slots
 * (D11). Mount with `key={token}`: a new sign-in starts with no pending command.
 */
export function SettlementBatchesWithRecorder(props: {
  token: string;
  onSession: () => void;
  enableConclusions?: boolean;
}) {
  const { token, onSession } = props;
  const [state, setState] = useState<State>({ periodId: '', view: IDLE, target: null, form: 0 });
  const [closed, setClosed] = useState<string[]>([]);
  const busy = state.view.phase === 'sending' || state.view.phase === 'unknown';
  const isOpen = (period: SettlementPeriod) =>
    period.status === 'OPEN' && !closed.includes(period.id);

  const open = (target: RecordTarget) => {
    if (busy) return;
    setState((s) => ({ periodId: target.periodId, view: IDLE, target, form: s.form + 1 }));
  };

  const send = async (command: BatchCommand, resent: boolean, reload: () => void) => {
    setState((s) => ({
      ...s,
      periodId: command.periodId,
      view: { phase: 'sending', command, resent },
    }));
    const next = settle(command, resent, await sendBatchCommand(token, command));
    if (next.session) return onSession();
    const v = next.view;
    const finished = v.phase === 'done' || (v.phase === 'failed' && v.periodClosed);
    setState((s) => ({ ...s, view: v, target: finished ? null : s.target }));
    if (v.phase === 'failed' && v.periodClosed) setClosed((c) => [...c, command.periodId]);
    if (next.reload) reload();
  };

  const renderActions = (batch: SettlementBatch, period: SettlementPeriod) =>
    isOpen(period) ? (
      <RowRecordButtons
        batch={batch}
        busy={busy}
        onOpen={(kind) => open({ kind, periodId: period.id, batch })}
      />
    ) : null;

  const renderPeriodActions = (ctx: { period: SettlementPeriod; reload: () => void }) => {
    const { period, reload } = ctx;
    const mine = state.periodId === period.id;
    const target = mine ? state.target : null;
    const view = mine ? state.view : IDLE;
    return (
      <div data-testid="record-panel" className="space-y-3">
        {isOpen(period) && !target && (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => open({ kind: 'register', periodId: period.id })}
          >
            {ACTION_TITLE.register}
          </button>
        )}
        {target && (
          <RecordForm
            key={state.form}
            target={target}
            locked={busy}
            unknown={view.phase === 'unknown'}
            onSubmit={(command) => void send(command, false, reload)}
            onResend={() => {
              if (view.phase === 'unknown') void send(view.command, true, reload);
            }}
            onCancel={() => setState((s) => ({ ...s, view: IDLE, target: null }))}
          />
        )}
        <RecordNotice view={view} />
      </div>
    );
  };

  return (
    <SettlementBatchesScreen
      token={token}
      onSession={onSession}
      renderActions={renderActions}
      renderPeriodActions={renderPeriodActions}
      enableConclusions={props.enableConclusions}
    />
  );
}
