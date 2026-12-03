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
 * longer the one that asked. Mount with `key={token}` so another session starts empty.
 */
export function useOutboxEvents(token: string, onSessionInvalid: () => void) {
  const [query, setQuery] = useState<Query>(DEFAULT_QUERY);
  const [result, setResult] = useState<Result | null>(null);
  const [denied, setDenied] = useState<OutboxApiError | null>(null);
  /** Counts from the newest successful read, kept while another status loads. */
  const [counts, setCounts] = useState<OutboxCounts | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    const abort = new AbortController();
    const mine = () => storedToken() === token;
    fetchOutboxPage(token, query.status, query.page, abort.signal).then(
      (page) => {
        if (abort.signal.aborted || !mine()) return;
        setResult({ query, page, error: null });
        setCounts(page.counts);
      },
      (caught: unknown) => {
        if (!mine()) return;
        const error = caught instanceof OutboxApiError ? caught : null;
        if (error?.kind === 'session' || error?.kind === 'forbidden') {
          // Access is gone: no queue data may stay visible, whichever request learned it.
          setDenied(error);
          setCounts(null);
          setResult(null);
          if (error.kind === 'session') sessionInvalid.current();
          return;
        }
        if (abort.signal.aborted) return;
        setResult({ query, page: null, error: error ?? new OutboxApiError('unavailable') });
      }
    );
    return () => abort.abort();
  }, [token, query]);

  const current = result?.query === query ? result : null;
  const showStatus = useCallback((status: OutboxStatus) => setQuery({ status, page: 1 }), []);
  const setPage = useCallback((page: number) => setQuery((prev) => ({ ...prev, page })), []);
  const reload = useCallback(() => setQuery((prev) => ({ ...prev })), []);
  const reset = useCallback(() => setQuery({ ...DEFAULT_QUERY }), []);
  const recheck = useCallback(() => {
    setDenied(null);
    setQuery((prev) => ({ ...prev }));
  }, []);

  return {
    status: query.status,
    page: query.page,
    counts,
    denied,
    loading: denied === null && current === null,
    data: denied ? null : (current?.page ?? null),
    error: denied ? null : (current?.error ?? null),
    showStatus,
    setPage,
    reload,
    reset,
    recheck,
  };
}
