'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  CancelError,
  keepsKey,
  postCancel,
  REASONS,
  type CancelFailure,
  type CancelReason,
  type CancelRequest,
} from './cancel-api';
import { dropKey, holdKey, newKey, readKey, type HeldKey } from './cancel-key';
import { CancelDialog } from './CancelDialog';
import { FAILURE_REASON, FAILURE_TEXT, OUTCOME, REASON_LABEL, TONE_CLASS } from './labels';

type Result =
  | { request: CancelRequest; correlationId: string; error?: undefined }
  | { error: CancelError; request?: undefined; correlationId?: undefined };

/** A request in one of these is settled: its key is freed (D13). */
const SETTLED = new Set<CancelRequest['status']>(['CANCELLED', 'REJECTED', 'MANUAL_REQUIRED']);
/** After these nothing more can be done from this screen. */
const CLOSED = new Set<CancelFailure>([
  'expired',
  'forbidden',
  'not_found',
  'shipment_already_cancelled',
  'shipment_not_cancellable',
]);
const isCurrentToken = (token: string) => {
  try {
    return window.localStorage.getItem('shipde_token') === token;
  } catch {
    return false;
  }
};

/**
 * FEAT-SHP-06 Slice B: the SCR-SHIP-01 cancel action over cancelShipment (D11–D14). Standalone so
 * the shipment detail screen can mount it; mount with `key` = token + shipment id.
 */
export function ShipmentCancelPanel(props: {
  shipmentId: string;
  token: string;
  onSignedOut: () => void;
}) {
  const { shipmentId, token, onSignedOut } = props;
  const [held, setHeld] = useState<HeldKey | null>(() => readKey(shipmentId));
  const [reason, setReason] = useState<CancelReason | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  const send = useCallback(
    (attempt: HeldKey) => {
      if (inFlight.current) return;
      const controller = new AbortController();
      inFlight.current = controller;
      setBusy(true);
      const signOut = () => {
        if (isCurrentToken(token)) onSignedOut();
      };
      const settle = (next: Result, free: boolean) => {
        if (controller.signal.aborted) return;
        if (free) {
          dropKey(shipmentId);
          setHeld(null);
        }
        setResult(next);
        setBusy(false);
        inFlight.current = null;
      };
      postCancel(token, shipmentId, attempt.key, attempt.reason, signOut, controller.signal).then(
        (answer) => settle(answer, SETTLED.has(answer.request.status)),
        (caught: unknown) => {
          const error =
            caught instanceof CancelError ? caught : new CancelError('unavailable', null);
          settle({ error }, !keepsKey(error.kind));
        }
      );
    },
    [token, shipmentId, onSignedOut]
  );

  const confirm = () => {
    setConfirming(false);
    if (!reason || held) return;
    const attempt = { key: newKey(), reason };
    holdKey(shipmentId, attempt);
    setHeld(attempt);
    send(attempt);
  };

  const closed =
    result?.request?.status === 'CANCELLED' || (result?.error && CLOSED.has(result.error.kind));
  const chosen = held?.reason ?? reason;
  return (
    <section
      aria-labelledby="cancel-heading"
      aria-busy={busy}
      className="modern-card max-w-3xl space-y-4 p-5"
      data-testid="cancel-panel"
    >
      <h2 id="cancel-heading" className="text-base font-semibold text-(--text-primary)">
        Hủy vận đơn trước khi lấy hàng
      </h2>
      <div aria-live="polite" className="space-y-3">
        {!busy && !result && held && (
          <p role="status" data-testid="cancel-held" className="text-sm text-(--status-warn-text)">
            Đã có yêu cầu hủy chưa rõ kết quả. Bấm Kiểm tra lại để hỏi lại bằng cùng mã yêu cầu.
          </p>
        )}
        {busy && (
          <p role="status" data-testid="cancel-sending" className="text-sm text-(--text-muted)">
            Đang gửi yêu cầu hủy tới hãng, có thể mất tới 20 giây…
          </p>
        )}
        {!busy && result?.request && <Outcome request={result.request} id={result.correlationId} />}
        {!busy && result?.error && (
          <Problem error={result.error} token={token} onSignedOut={onSignedOut} />
        )}
      </div>
      {!closed && (
        <fieldset disabled={busy || held !== null} className="space-y-2">
          <legend className="text-sm font-medium text-(--text-primary)">Lý do hủy</legend>
          {REASONS.map((code) => (
            <label key={code} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="cancel-reason"
                value={code}
                checked={chosen === code}
                onChange={() => setReason(code)}
              />
              {REASON_LABEL[code]}
            </label>
          ))}
        </fieldset>
      )}
      {!closed && held && (
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => send(held)}
          data-testid="cancel-retry"
        >
          {busy ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
        </button>
      )}
      {!closed && !held && (
        <button
          type="button"
          className="btn-primary"
          disabled={busy || !reason}
          onClick={() => setConfirming(true)}
          data-testid="cancel-open"
        >
          Hủy vận đơn
        </button>
      )}
      {confirming && reason && (
        <CancelDialog reason={reason} onConfirm={confirm} onClose={() => setConfirming(false)} />
      )}
    </section>
  );
}

function Outcome({ request, id }: { request: CancelRequest; id: string }) {
  const outcome = OUTCOME[request.status];
  return (
    <div
      role={outcome.tone === 'ok' ? 'status' : 'alert'}
      data-testid={`cancel-outcome-${request.status.toLowerCase()}`}
      className={`space-y-1 rounded-lg border p-3 text-sm ${TONE_CLASS[outcome.tone]}`}
    >
      <p className="font-semibold">{outcome.title}</p>
      <p>{outcome.detail}</p>
      {request.failure_code && <p>{FAILURE_REASON[request.failure_code]}</p>}
      <CorrelationId value={id} />
    </div>
  );
}

function Problem(props: { error: CancelError; token: string; onSignedOut: () => void }) {
  const { error, token, onSignedOut } = props;
  const [title, detail] = FAILURE_TEXT[error.kind];
  return (
    <div
      role="alert"
      data-testid={`cancel-${error.kind.replace(/_/g, '-')}`}
      className={`space-y-2 rounded-lg border p-3 text-sm ${TONE_CLASS[error.kind === 'forbidden' ? 'warn' : 'risk']}`}
    >
      <p className="font-semibold">{title}</p>
      <p>{detail}</p>
      <CorrelationId value={error.correlationId} />
      {error.kind === 'expired' && (
        <Link
          className="btn-secondary"
          href="/"
          onClick={() => {
            if (isCurrentToken(token)) onSignedOut();
          }}
        >
          Đăng nhập lại
        </Link>
      )}
    </div>
  );
}
