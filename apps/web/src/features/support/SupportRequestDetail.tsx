'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isStoredToken } from './draft-store';
import { fetchSupportRequest, SupportRequestError, type SupportTicket } from './support-api';
import { CONTEXT, STATUS, when } from './support-labels';
import { SupportProblem } from './SupportProblem';

type Load = { key: string; base: string } & (
  | { ticket: SupportTicket; error?: undefined }
  | { error: SupportRequestError; ticket?: undefined }
);

/**
 * SCR-SUP-03 header: one ticket of the signed-in shop, read back from the API. A new `revision`
 * reads it again while the previous header (and `children`) stay on screen.
 */
export function SupportRequestDetail({
  id,
  token,
  onSignedOut,
  focusHeading = false,
  revision = 0,
  children,
}: {
  id: string;
  token: string;
  onSignedOut: () => void;
  focusHeading?: boolean;
  revision?: number;
  children?: (ticket: SupportTicket) => React.ReactNode;
}) {
  const [load, setLoad] = useState<Load | null>(null);
  const [attempt, setAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const signOut = useRef(onSignedOut);
  useEffect(() => {
    signOut.current = onSignedOut;
  }, [onSignedOut]);
  const base = `${token}|${id}`;
  const key = `${base}|${attempt}|${revision}`;

  useEffect(() => {
    const requestId = `web-${attempt}-${Date.now().toString(36)}`;
    const controller = new AbortController();
    fetchSupportRequest(token, id, controller.signal, requestId).then(
      (ticket) => {
        if (!controller.signal.aborted) setLoad({ key, base, ticket });
      },
      (caught: unknown) => {
        if (controller.signal.aborted) return;
        const error =
          caught instanceof SupportRequestError
            ? caught
            : new SupportRequestError('unavailable', requestId);
        setLoad({ key, base, error });
        // D8: a 401 signs out only while the token that got it is still the stored one; another tab
        // may have signed in while this read was in flight (review round 12).
        if (error.kind === 'unauthenticated' && isStoredToken(token)) signOut.current();
      }
    );
    return () => controller.abort();
  }, [key, base, token, id, attempt]);

  const current = load?.key === key || (load?.base === base && load.ticket) ? load : null;
  const ticket = current?.ticket;
  useEffect(() => {
    if (ticket && focusHeading) heading.current?.focus();
  }, [ticket, focusHeading]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (!current) {
    return (
      <p role="status" aria-busy="true" className="text-sm text-[var(--text-muted)]">
        Đang tải yêu cầu hỗ trợ…
      </p>
    );
  }
  if (current.error) {
    return <SupportProblem error={current.error} action="read" onRetry={retry} />;
  }
  const status = STATUS[current.ticket.status];
  return (
    <article data-testid="support-detail" className="max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold break-words text-[var(--text-primary)]"
        >
          {current.ticket.subject}
        </h2>
        <span className={status.badge}>{status.label}</span>
      </div>
      <dl className="space-y-2 text-sm">
        <div className="flex flex-col sm:flex-row sm:gap-6">
          <dt className="shrink-0 text-[var(--text-muted)] sm:w-28">Mã yêu cầu</dt>
          <dd className="font-mono break-all">{current.ticket.id}</dd>
        </div>
        <div className="flex flex-col sm:flex-row sm:gap-6">
          <dt className="shrink-0 text-[var(--text-muted)] sm:w-28">Gắn với</dt>
          <dd>
            {CONTEXT[current.ticket.context_type]}
            {current.ticket.context_id && (
              <span className="ml-2 font-mono break-all">{current.ticket.context_id}</span>
            )}
          </dd>
        </div>
        <div className="flex flex-col sm:flex-row sm:gap-6">
          <dt className="shrink-0 text-[var(--text-muted)] sm:w-28">Tạo lúc</dt>
          <dd className="tabular-nums">{when(current.ticket.created_at)}</dd>
        </div>
      </dl>
      <section aria-labelledby="support-description" className="space-y-1">
        <h3 id="support-description" className="text-sm font-semibold">
          Mô tả
        </h3>
        <p className="text-sm whitespace-pre-wrap break-words text-[var(--text-secondary)]">
          {current.ticket.description}
        </p>
      </section>
      {children?.(current.ticket)}
    </article>
  );
}
