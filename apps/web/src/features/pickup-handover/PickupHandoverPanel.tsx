'use client';

import type { PickupHandover, PickupRequest } from '@shipde/contracts';
import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { formatVietnamTime } from '../tracking/timestamp';
import { type Answer, HandoverError, keepsKey, postHandover } from './handover-api';
import { dropHeld, type HeldHandover, holdHandover, newKey, readHeld } from './handover-key';
import { HandoverDialog } from './HandoverDialog';
import { HandoverResult } from './HandoverResult';
import { CARRIER_LABEL, FAILURE_TEXT, SHIFT_LABEL, TONE_CLASS } from './labels';
import { isCurrentToken, usePickupHandover } from './usePickupHandover';

/**
 * FEAT-PUP-02 Slice B (D8–D11): the SCR-PICK-01 handover over getPickupRequest, getPickupHandover
 * and recordPickupHandover. Standalone so the pickup screen can mount it; mount with `key` = token +
 * request id.
 */
export function PickupHandoverPanel(props: {
  requestId: string;
  token: string;
  onSignedOut: () => void;
}) {
  const { requestId, token, onSignedOut } = props;
  const { view, reload, recorded } = usePickupHandover(requestId, token, onSignedOut);
  // A stored handover settles any key a lost answer left behind (D10).
  useEffect(() => {
    if (view.phase === 'recorded') dropHeld(requestId);
  }, [view.phase, requestId]);
  if (view.phase === 'loading') return <LoadingPanel label="Đang tải yêu cầu lấy hàng…" />;
  if (view.phase === 'failed') {
    const { kind, correlationId } = view.error;
    if (kind === 'forbidden')
      return (
        <ForbiddenPanel
          message={FAILURE_TEXT.forbidden[1]}
          correlationId={correlationId}
          links={[{ href: '/', label: 'Về trang chủ' }]}
          onRetry={reload}
        />
      );
    if (kind === 'expired' || kind === 'not_found')
      return <Notice error={view.error} token={token} onSignedOut={onSignedOut} />;
    const [title, message] = FAILURE_TEXT.unavailable;
    return <ErrorPanel title={title} error={{ message, correlationId }} onRetry={reload} />;
  }
  return (
    <section
      aria-labelledby="handover-heading"
      className="modern-card max-w-3xl space-y-4 p-5"
      data-testid="handover-panel"
    >
      <RequestSummary request={view.request.data} />
      {view.phase === 'recorded' ? (
        <HandoverResult handover={view.handover.data} id={view.handover.correlationId} />
      ) : (
        <Checklist
          request={view.request}
          token={token}
          onSignedOut={onSignedOut}
          onReload={reload}
          onRecorded={recorded}
        />
      )}
    </section>
  );
}

function RequestSummary({ request }: { request: PickupRequest }) {
  return (
    <header className="space-y-1 text-sm">
      <h2 id="handover-heading" className="text-base font-semibold text-(--text-primary)">
        Bàn giao kiện cho tài xế
      </h2>
      <p data-testid="handover-request">
        {CARRIER_LABEL[request.carrier_code]} · ngày {request.pickup_date} ·{' '}
        {SHIFT_LABEL[request.shift]} · từ {formatVietnamTime(request.window_start)} đến{' '}
        {formatVietnamTime(request.window_end)}
      </p>
    </header>
  );
}

function Checklist(props: {
  request: Answer<PickupRequest>;
  token: string;
  onSignedOut: () => void;
  onReload: () => void;
  onRecorded: (request: Answer<PickupRequest>, handover: Answer<PickupHandover>) => void;
}) {
  const { request, token, onSignedOut, onReload, onRecorded } = props;
  const requestId = request.data.id;
  const expected = request.data.shipment_ids;
  const [held, setHeld] = useState<HeldHandover | null>(() => readHeld(requestId));
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(held?.ids ?? []));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<HandoverError | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  const send = useCallback(
    (attempt: HeldHandover) => {
      if (inFlight.current) return;
      const controller = new AbortController();
      inFlight.current = controller;
      setBusy(true);
      setError(null);
      const c = {
        token,
        requestId,
        signal: controller.signal,
        onExpired: () => {
          if (isCurrentToken(token)) onSignedOut();
        },
      };
      const done = (free: boolean) => {
        if (free) {
          dropHeld(requestId);
          setHeld(null);
        }
        setBusy(false);
        inFlight.current = null;
      };
      postHandover(c, attempt.key, attempt.ids).then(
        (handover) => {
          if (controller.signal.aborted) return;
          done(true);
          onRecorded(request, handover);
        },
        (caught: unknown) => {
          if (controller.signal.aborted) return;
          const next =
            caught instanceof HandoverError ? caught : new HandoverError('unavailable', null);
          done(!keepsKey(next.kind));
          setError(next);
        }
      );
    },
    [token, requestId, request, onSignedOut, onRecorded]
  );

  const confirm = () => {
    setConfirming(false);
    if (held) return;
    const attempt = { key: newKey(), ids: expected.filter((id) => ticked.has(id)) };
    holdHandover(requestId, attempt);
    setHeld(attempt);
    send(attempt);
  };
  const toggle = (id: string) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const locked = busy || held !== null;
  const handed = expected.filter((id) => ticked.has(id)).length;

  return (
    <div className="space-y-3">
      <div aria-live="polite" className="space-y-3">
        {!busy && !error && held && (
          <p
            role="status"
            data-testid="handover-held"
            className="text-sm text-(--status-warn-text)"
          >
            Đã có lần ghi nhận bàn giao chưa rõ kết quả. Bấm Kiểm tra lại để hỏi lại bằng cùng mã
            yêu cầu.
          </p>
        )}
        {busy && (
          <p role="status" data-testid="handover-sending" className="text-sm text-(--text-muted)">
            Đang ghi nhận bàn giao…
          </p>
        )}
        {!busy && error && <Notice error={error} token={token} onSignedOut={onSignedOut} />}
      </div>
      <fieldset disabled={locked} className="space-y-2">
        <legend className="text-sm font-medium text-(--text-primary)">
          Đánh dấu các kiện tài xế đã nhận ({handed}/{expected.length})
        </legend>
        <div className="flex gap-2">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setTicked(new Set(expected))}
          >
            Chọn tất cả
          </button>
          <button type="button" className="btn-secondary" onClick={() => setTicked(new Set())}>
            Bỏ chọn
          </button>
        </div>
        <ul className="space-y-1" data-testid="handover-checklist">
          {expected.map((id) => (
            <li key={id}>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={ticked.has(id)} onChange={() => toggle(id)} />
                <code className="font-mono text-xs break-all">{id}</code>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        {held ? (
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => send(held)}
            data-testid="handover-retry"
          >
            {busy ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => setConfirming(true)}
            data-testid="handover-open"
          >
            Ghi nhận bàn giao
          </button>
        )}
        {error && !held && error.kind !== 'expired' && (
          <button
            type="button"
            className="btn-secondary"
            onClick={onReload}
            data-testid="handover-reload"
          >
            Tải lại
          </button>
        )}
      </div>
      {confirming && (
        <HandoverDialog
          handed={handed}
          missing={expected.length - handed}
          onConfirm={confirm}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

function Notice(props: { error: HandoverError; token: string; onSignedOut: () => void }) {
  const { error, token, onSignedOut } = props;
  const [title, detail] = FAILURE_TEXT[error.kind];
  return (
    <div
      role="alert"
      data-testid={`handover-${error.kind.replace(/_/g, '-')}`}
      className={`space-y-2 rounded-lg border p-3 text-sm ${TONE_CLASS[error.kind === 'unavailable' ? 'risk' : 'warn']}`}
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
