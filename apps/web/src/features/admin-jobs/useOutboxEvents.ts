'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  OutboxApiError,
  fetchOutboxPage,
  storedToken,
  type OutboxCounts,
  type OutboxPage,
  type OutboxStatus,
} from './outbox-api';

interface Query {
  status: OutboxStatus;
  page: number;
}
type Result = { query: Query; page: OutboxPage | null; error: OutboxApiError | null };

export const DEFAULT_QUERY: Query = { status: 'FAILED', page: 1 };

function subscribeToStorage(onChange: () => void) {
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
}

/** The stored session token, re-read when another tab signs in or out. */
export function useStoredToken(): string | null {
  return useSyncExternalStore(subscribeToStorage, storedToken, () => null);
}

/**
 * Server state for the outbox queue. Every status, page or reload is a new query object: the
 * previous request is aborted and its answer dropped. A 401 or 403 is applied even when it
 * belongs to a superseded request, and every answer is ignored once the stored session is no
 * longer the one that asked. Once access is denied, no answer is applied (not even a 200 already
 * in flight for a newer query) until `recheck` sends a fresh read. Mount with `key={token}` so
 * another session starts empty.
 */
export function useOutboxEvents(token: string, onSessionInvalid: () => void) {
  const [query, setQuery] = useState<Query>(DEFAULT_QUERY);
  const [result, setResult] = useState<Result | null>(null);
  const [denied, setDenied] = useState<OutboxApiError | null>(null);
  /** Counts from the newest successful read, kept while another status loads. */
  const [counts, setCounts] = useState<OutboxCounts | null>(null);
  /**
   * Set synchronously with a denial so an answer racing the re-render is dropped too. `epoch`
   * moves on every denial and recheck: a request applies only within the epoch it started in.
   */
  const locked = useRef(false);
  const epoch = useRef(0);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  /**
   * Shared B2/B3 denial lock for both list reads and dead-letter commands (D1 guards both by the
   * same current PLATFORM_ADMIN role). Sets lock + epoch synchronously so no in-flight 200 can
   * repopulate counts or rows, and signs out only when the stored token still matches this tab.
   */
  const applyDenial = useCallback(
    (error: OutboxApiError) => {
      locked.current = true;
      epoch.current += 1;
      setDenied(error);
      setCounts(null);
      setResult(null);
      if (error.kind === 'session' && storedToken() === token) {
        sessionInvalid.current();
      }
    },
    [token]
  );

  const deny = useCallback(
    (kind: 'session' | 'forbidden', correlationId: string | null = null) => {
      applyDenial(new OutboxApiError(kind, correlationId));
    },
    [applyDenial]
  );

  useEffect(() => {
    if (locked.current) return;
    const abort = new AbortController();
    const started = epoch.current;
    const mine = () => storedToken() === token;
    const open = () => !abort.signal.aborted && !locked.current && epoch.current === started;
    fetchOutboxPage(token, query.status, query.page, abort.signal).then(
      (page) => {
        if (!open() || !mine()) return;
        setResult({ query, page, error: null });
        setCounts(page.counts);
      },
      (caught: unknown) => {
        const error = caught instanceof OutboxApiError ? caught : null;
        if (error?.kind === 'session' || error?.kind === 'forbidden') {
          // Access is gone: no queue data may stay visible, whichever request learned it.
          applyDenial(error);
          return;
        }
        if (!open() || !mine()) return;
        setResult({ query, page: null, error: error ?? new OutboxApiError('unavailable') });
      }
    );
    return () => abort.abort();
  }, [token, query, applyDenial]);

  const current = result?.query === query ? result : null;
  const showStatus = useCallback((status: OutboxStatus) => setQuery({ status, page: 1 }), []);
  const setPage = useCallback((page: number) => setQuery((prev) => ({ ...prev, page })), []);
  const reload = useCallback(() => setQuery((prev) => ({ ...prev })), []);
  const reset = useCallback(() => setQuery({ ...DEFAULT_QUERY }), []);
  const recheck = useCallback(() => {
    // Requests from before the recheck are outside the new epoch; only the fresh read applies.
    epoch.current += 1;
    locked.current = false;
    setDenied(null);
    setQuery((prev) => ({ ...prev }));
  }, []);
  const isLocked = useCallback(() => locked.current, []);
  const currentEpoch = useCallback(() => epoch.current, []);
  const isEpochOpen = useCallback(
    (started: number) => !locked.current && epoch.current === started,
    []
  );

  return {
    status: query.status,
    page: query.page,
    counts: denied ? null : counts,
    denied,
    loading: denied === null && current === null,
    data: denied ? null : (current?.page ?? null),
    error: denied ? null : (current?.error ?? null),
    showStatus,
    setPage,
    reload,
    reset,
    recheck,
    deny,
    isLocked,
    currentEpoch,
    isEpochOpen,
  };
}
