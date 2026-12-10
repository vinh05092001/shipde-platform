'use client';

import type { PickupHandover, PickupRequest } from '@shipde/contracts';
import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PackageCheck, SearchX } from 'lucide-react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { formatVietnamTime } from '../tracking/timestamp';
import { type Answer, HandoverError, keepsKey, postHandover } from './handover-api';
import { dropHeld, type HeldHandover, holdHandover, newKey, readHeld } from './handover-key';
import { HandoverDialog } from './HandoverDialog';
import { HandoverResult, ParcelReference } from './HandoverResult';
import { CARRIER_LABEL, FAILURE_TEXT, SHIFT_LABEL } from './labels';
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
        <div role="alert">
          <EmptyState
            kind="forbidden"
            testId="state-forbidden"
            title="Bạn không có quyền xem nội dung này (403)"
            description={FAILURE_TEXT.forbidden[1]}
            details={correlationId && <CorrelationId value={correlationId} />}
            action={
              <div className="flex flex-wrap gap-2">
                <Link href="/" className="btn-secondary">
                  Về trang chủ
                </Link>
                <button type="button" className="btn-secondary" onClick={reload}>
                  Kiểm tra lại quyền
                </button>
              </div>
            }
          />
        </div>
      );
    if (kind === 'expired' || kind === 'not_found')
      return <Notice error={view.error} token={token} onSignedOut={onSignedOut} />;
    const [title, message] = FAILURE_TEXT.unavailable;
    return (
      <EmptyState
        key={correlationId}
        kind="error"
        testId="state-error"
        title={title}
        description={message}
        details={correlationId && <CorrelationId value={correlationId} />}
        action={
          <button type="button" className="btn-secondary" onClick={reload}>
            Thử lại
          </button>
        }
      />
    );
  }
  return (
    <section
      aria-label="Bàn giao kiện cho tài xế"
      className="console-stack min-w-0"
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
    <SectionCard title="Thông tin yêu cầu lấy hàng" icon={PackageCheck}>
      <p data-testid="handover-request" className="text-sm tabular-nums">
        {CARRIER_LABEL[request.carrier_code]} · ngày {request.pickup_date} ·{' '}
        {SHIFT_LABEL[request.shift]} · từ {formatVietnamTime(request.window_start)} đến{' '}
        {formatVietnamTime(request.window_end)}
      </p>
    </SectionCard>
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
    <SectionCard>
      <div className="grid min-w-0 gap-3">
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
          {!busy && error && <Notice error={error} token={token} onSignedOut={onSignedOut} plain />}
        </div>
        <fieldset disabled={locked} className="space-y-2">
          <legend className="text-sm font-medium text-(--text-primary)">
            Đánh dấu các kiện tài xế đã nhận ({handed}/{expected.length})
          </legend>
          <div className="flex flex-wrap gap-2">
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
          <ul className="grid gap-2" data-testid="handover-checklist">
            {expected.map((id, index) => (
              <li
                key={id}
                className="grid min-w-0 gap-2 rounded-md border border-(--border-subtle) p-3 sm:grid-cols-2"
              >
                <label className="flex min-h-10 items-center gap-2 text-sm">
                  <input type="checkbox" checked={ticked.has(id)} onChange={() => toggle(id)} />
                  <span className="font-medium">Kiện {index + 1}</span>
                </label>
                <ParcelReference shipmentId={id} />
              </li>
            ))}
          </ul>
          {expected.length === 0 && (
            <EmptyState variant="plain" title="Không có kiện trong yêu cầu này" />
          )}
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
              className={confirming ? 'btn-secondary' : 'btn-primary'}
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
    </SectionCard>
  );
}

function Notice(props: {
  error: HandoverError;
  token: string;
  onSignedOut: () => void;
  plain?: boolean;
}) {
  const { error, token, onSignedOut, plain } = props;
  const [title, detail] = FAILURE_TEXT[error.kind];
  return (
    <EmptyState
      key={error.correlationId}
      kind="error"
      variant={plain ? 'plain' : 'card'}
      testId={`handover-${error.kind.replace(/_/g, '-')}`}
      icon={error.kind === 'not_found' ? SearchX : undefined}
      title={title}
      description={detail}
      details={error.correlationId && <CorrelationId value={error.correlationId} />}
      action={
        error.kind === 'expired' && (
          <Link
            className="btn-secondary"
            href="/"
            onClick={() => {
              if (isCurrentToken(token)) onSignedOut();
            }}
          >
            Đăng nhập lại
          </Link>
        )
      }
    />
  );
}
