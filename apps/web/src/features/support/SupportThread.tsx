'use client';

import React, { useEffect, useRef, useState } from 'react';
import { SupportRequestError } from './support-api';
import { when } from './support-labels';
import { fetchReplies, type SupportReply, THREAD_PAGE } from './support-thread-api';
import { SupportProblem } from './SupportProblem';

type Pages = { replies: SupportReply[]; more: boolean; offset: number };

/** SCR-SUP-03 thread: replies oldest first, one page of 100 at a time. */
export function SupportThread({
  ticketId,
  token,
  onSignedOut,
}: {
  ticketId: string;
  token: string;
  onSignedOut: () => void;
}) {
  const [pages, setPages] = useState<Pages | null>(null);
  const [failed, setFailed] = useState<{ at: string; error: SupportRequestError } | null>(null);
  // Next offset to read; bumping `attempt` retries the same offset after a failure.
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const signOut = useRef(onSignedOut);
  useEffect(() => {
    signOut.current = onSignedOut;
  }, [onSignedOut]);

  useEffect(() => {
    const requestId = `web-${attempt}-${Date.now().toString(36)}`;
    const controller = new AbortController();
    const at = `${offset}|${attempt}`;
    fetchReplies(token, ticketId, offset, controller.signal, requestId).then(
      (replies) => {
        if (controller.signal.aborted) return;
        setPages((prev) => ({
          replies: [...(offset > 0 && prev ? prev.replies : []), ...replies],
          more: replies.length === THREAD_PAGE,
          offset,
        }));
      },
      (caught: unknown) => {
        if (controller.signal.aborted) return;
        const failure =
          caught instanceof SupportRequestError
            ? caught
            : new SupportRequestError('unavailable', requestId);
        setFailed({ at, error: failure });
        if (failure.kind === 'unauthenticated') signOut.current();
      }
    );
    return () => controller.abort();
  }, [token, ticketId, offset, attempt]);

  const error = failed?.at === `${offset}|${attempt}` ? failed.error : null;
  const loading = !error && pages?.offset !== offset;
  return (
    <section aria-labelledby="support-thread" aria-busy={loading} className="space-y-3">
      <h3 id="support-thread" className="text-sm font-semibold">
        Trao đổi
      </h3>
      {pages && pages.replies.length === 0 && !loading && (
        <p className="text-sm text-[var(--text-muted)]">Chưa có phản hồi nào.</p>
      )}
      {pages && pages.replies.length > 0 && (
        <ol data-testid="support-thread-list" className="space-y-2">
          {pages.replies.map((reply) => (
            <li key={reply.id} className="rounded-lg border border-[var(--border-subtle)] p-3">
              <p className="text-xs text-[var(--text-muted)]">
                {reply.author_role === 'SHOP' ? 'Shop' : 'Ship Dễ'} ·{' '}
                <span className="tabular-nums">{when(reply.created_at)}</span>
              </p>
              <p className="text-sm whitespace-pre-wrap break-words">{reply.message}</p>
            </li>
          ))}
        </ol>
      )}
      {loading && (
        <p role="status" className="text-sm text-[var(--text-muted)]">
          Đang tải phản hồi…
        </p>
      )}
      {error && (
        <SupportProblem error={error} action="read" onRetry={() => setAttempt((n) => n + 1)} />
      )}
      {pages?.more && !loading && !error && (
        <button
          type="button"
          className="btn-secondary"
          onClick={() => setOffset(pages.replies.length)}
        >
          Tải thêm phản hồi
        </button>
      )}
    </section>
  );
}
