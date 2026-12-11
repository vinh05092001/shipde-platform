'use client';

import { readBrowserSession } from '@/lib/session-transport';
import Link from 'next/link';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchRecoveryPlan, RecoveryError, type RecoveryPlan } from './api';
import { FAILURE_LABEL } from './labels';
import { RecoveryPlanView, type HostActions } from './RecoveryPlanView';

type Result =
  | { key: string; base: string; plan: RecoveryPlan; correlationId: string; error?: undefined }
  | { key: string; base: string; error: RecoveryError; plan?: undefined };

/** A 401 ends the session only if it answered the token still stored (not a stale tab's). */
const isCurrentToken = (token: string) =>
  typeof window !== 'undefined' && readBrowserSession(window.localStorage) === token;

/** `randomUUID` only exists on HTTPS and localhost; `getRandomValues` works on every origin. */
const requestId = () =>
  `web-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
/** A fresh id for each read: the read's key only selects when a new one is drawn. */
const requestIdFor = (_read: string) => requestId();

/**
 * FEAT-AVL-02 Slice B: the no-option recovery panel over getShipmentDraftRecovery. Standalone so
 * SCR-QUOTE-01 can mount it once that screen exists (D9.1); `host` lets that screen take over the
 * actions only it can perform.
 */
export function ShipmentRecoveryPanel(props: {
  draftId: string;
  token: string;
  onSignedOut: () => void;
  host?: HostActions;
}) {
  const { draftId, token, onSignedOut, host = {} } = props;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  /**
   * The token that received a 403 and the lookup code of its status line: locked from the status
   * line on, even if the call was dropped; the body's code replaces it once read.
   */
  const [lockedFor, setLockedFor] = useState<{ token: string; correlationId: string } | null>(null);
  const lockedRef = useRef<string | null>(null);
  const signOut = useRef(onSignedOut);
  useEffect(() => {
    signOut.current = onSignedOut;
  }, [onSignedOut]);
  const base = `${token}|${draftId}`;
  const key = `${base}|${attempt}`;
  const locked = lockedFor?.token === token;
  /** This read's client request id: the loading state's lookup code and the lost answer's. */
  const id = useMemo(() => requestIdFor(key), [key]);

  useEffect(() => {
    if (lockedRef.current === token) return;
    const controller = new AbortController();
    const onStatus = (kind: RecoveryError['kind'], correlationId: string) => {
      if (kind === 'forbidden') {
        lockedRef.current = token;
        setLockedFor({ token, correlationId });
      }
      if (kind === 'expired' && isCurrentToken(token)) signOut.current();
    };
    fetchRecoveryPlan(token, draftId, id, onStatus, controller.signal).then(
      ({ plan, correlationId }) => {
        if (!controller.signal.aborted) setResult({ key, base, plan, correlationId });
      },
      (caught: unknown) => {
        if (controller.signal.aborted) return;
        const error =
          caught instanceof RecoveryError ? caught : new RecoveryError('unavailable', id);
        setResult({ key, base, error });
      }
    );
    return () => controller.abort();
  }, [id, key, base, token, draftId]);

  const pending = result?.key !== key;
  const retry = useCallback(() => {
    if (!pending) setAttempt((n) => n + 1);
  }, [pending]);
  // A re-check keeps the last plan of this draft on screen while it is pending.
  const shown = result?.base === base ? result : null;

  let body: React.ReactNode;
  if (locked) {
    body = (
      <Problem
        kind="forbidden"
        correlationId={
          shown?.error?.kind === 'forbidden'
            ? shown.error.correlationId
            : (lockedFor?.correlationId ?? null)
        }
        token={token}
      />
    );
  } else if (shown?.error && !pending) {
    body = (
      <Problem
        kind={shown.error.kind}
        correlationId={shown.error.correlationId}
        token={token}
        onRetry={shown.error.kind === 'unavailable' ? retry : undefined}
        onSignedOut={onSignedOut}
      />
    );
  } else if (shown?.plan) {
    body = (
      <>
        <RecoveryPlanView plan={shown.plan} host={host} pending={pending} onRetry={retry} />
        <p className="text-xs text-[var(--text-muted)]">
          Mã tra cứu: <span className="font-mono">{shown.correlationId}</span>
        </p>
      </>
    );
  } else {
    body = (
      <div
        role="status"
        aria-busy="true"
        className="space-y-1 text-sm text-[var(--text-muted)]"
        data-testid="recovery-loading"
      >
        <p>Đang tải cách xử lý cho bản nháp…</p>
        <p className="text-xs">
          Mã tra cứu: <span className="font-mono">{id}</span>
        </p>
      </div>
    );
  }
  return (
    <section
      aria-labelledby="recovery-heading"
      aria-busy={pending && !locked}
      className="max-w-4xl space-y-3"
      data-testid="recovery-panel"
    >
      <h2 id="recovery-heading" className="text-base font-semibold text-[var(--text-primary)]">
        Vì sao chưa có lựa chọn vận chuyển
      </h2>
      <div aria-live="polite">{body}</div>
    </section>
  );
}

function Problem(props: {
  kind: RecoveryError['kind'];
  correlationId: string | null;
  token: string;
  onRetry?: () => void;
  onSignedOut?: () => void;
}) {
  const { kind, correlationId, token, onRetry, onSignedOut } = props;
  return (
    <div
      role="alert"
      data-testid={`recovery-${kind}`}
      className="space-y-2 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-3 text-sm text-[var(--status-risk-text)]"
    >
      <p>{FAILURE_LABEL[kind]}</p>
      {correlationId && (
        <p className="text-xs text-[var(--text-secondary)]">
          Mã tra cứu: <span className="font-mono">{correlationId}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {onRetry && (
          <button type="button" className="btn-secondary" onClick={onRetry}>
            Thử lại
          </button>
        )}
        {kind === 'expired' && (
          <Link
            className="btn-secondary"
            href="/"
            onClick={() => {
              if (isCurrentToken(token)) onSignedOut?.();
            }}
          >
            Đăng nhập lại
          </Link>
        )}
      </div>
    </div>
  );
}
