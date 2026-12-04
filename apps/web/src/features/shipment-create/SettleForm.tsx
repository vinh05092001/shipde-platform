'use client';

import React, { useEffect, useRef, useState } from 'react';
import { RISK } from '../shipment-drafts/DraftOutcome';
import type { CreateCommand } from './create-api';
import {
  SettleError,
  sendSettle,
  settleBody,
  settleFailureText,
  type SettleBody,
} from './settle-api';

export interface SettleFormProps {
  token: string;
  /** The command this tab holds, waiting for MANUAL_RECONCILIATION (D19). */
  command: CreateCommand;
  /** A recorded settle: the create section shows it and re-reads the draft. */
  onSettled: (command: CreateCommand) => void;
  /** Someone settled or moved it first: re-read the command with the frozen create key. */
  onChanged: () => void;
  onExpired: () => void;
}

/** SCR-SHIP-01 manual settle form (FEAT-SHP-02 Slice C, D19–D21). */
export function SettleForm({ token, command, onSettled, onChanged, onExpired }: SettleFormProps) {
  const [outcome, setOutcome] = useState<SettleBody['outcome'] | ''>('');
  const [waybill, setWaybill] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<SettleError | null>(null);
  // D21: after an unanswered settle only exactly that body may be sent again.
  const [pending, setPending] = useState<SettleBody | null>(null);
  const busy = useRef<AbortController | null>(null);
  useEffect(() => () => busy.current?.abort(), []);

  const dispatch = async (body: SettleBody) => {
    if (busy.current) return;
    const controller = new AbortController();
    busy.current = controller;
    setSending(true);
    setError(null);
    try {
      const settled = await sendSettle(token, command, body, controller.signal);
      setPending(null);
      onSettled(settled);
    } catch (caught) {
      if (controller.signal.aborted) return;
      const failure = caught instanceof SettleError ? caught : new SettleError('unknown', null);
      setError(failure);
      setPending(failure.kind === 'unknown' ? body : null);
      if (failure.kind === 'unauthenticated') onExpired();
      if (failure.kind === 'changed') onChanged();
    } finally {
      if (busy.current === controller) {
        busy.current = null;
        setSending(false);
      }
    }
  };

  const submit = () => {
    if (pending) return void dispatch(pending);
    if (!outcome || !confirmed) return;
    const body = settleBody(command, outcome, waybill);
    setInvalid(body === null);
    if (body) void dispatch(body);
  };

  const locked = sending || pending !== null;
  return (
    <form
      className="space-y-3"
      aria-busy={sending}
      data-testid="settle-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <fieldset className="space-y-1" disabled={locked}>
        <legend className="text-sm font-medium">Kết quả đối soát với hãng</legend>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name="settle-outcome"
            checked={outcome === 'CREATED'}
            onChange={() => setOutcome('CREATED')}
          />
          Hãng đã tạo vận đơn
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name="settle-outcome"
            checked={outcome === 'NOT_CREATED'}
            onChange={() => setOutcome('NOT_CREATED')}
          />
          Hãng xác nhận chưa tạo vận đơn
        </label>
      </fieldset>
      {outcome === 'CREATED' && (
        <div className="space-y-1">
          <label htmlFor="settle-waybill" className="block text-sm font-medium">
            Mã vận đơn hãng đã cấp
          </label>
          <input
            id="settle-waybill"
            className="modern-input"
            value={waybill}
            maxLength={80}
            disabled={locked}
            aria-invalid={invalid}
            aria-describedby={invalid ? 'settle-waybill-error' : undefined}
            onChange={(e) => {
              setWaybill(e.target.value);
              setInvalid(false);
            }}
          />
          {invalid && (
            <p
              id="settle-waybill-error"
              role="alert"
              className="text-sm text-[var(--status-risk-text)]"
            >
              Mã vận đơn chỉ gồm chữ, số, dấu chấm, gạch dưới, gạch ngang; tối đa 64 ký tự.
            </p>
          )}
        </div>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={locked}
          data-testid="settle-confirm"
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        Tôi đã đối chiếu trực tiếp với hãng vận chuyển (lần gửi {command.attempt}).
      </label>
      {error && (
        <div role="alert" className={RISK} data-testid="settle-error">
          <p>{settleFailureText(error.kind)}</p>
          {error.correlationId && (
            <p className="text-xs">
              Mã tra cứu: <span className="font-mono break-all">{error.correlationId}</span>
            </p>
          )}
        </div>
      )}
      <button
        type="submit"
        className="btn-primary"
        data-testid="settle-send"
        disabled={sending || (!pending && (!outcome || !confirmed))}
      >
        {sending
          ? 'Đang ghi kết quả…'
          : pending
            ? 'Gửi lại đúng kết quả đã chọn'
            : 'Ghi kết quả đối soát'}
      </button>
    </form>
  );
}
