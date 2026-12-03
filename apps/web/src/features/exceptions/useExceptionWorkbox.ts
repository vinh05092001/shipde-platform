'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  WorkboxError,
  clientRequestId,
  fetchWorkbox,
  loadAccess,
  type Access,
  type WorkboxFilters,
  type WorkboxPage,
} from './exceptions-api';

export const NO_FILTERS: WorkboxFilters = { type: '', status: '' };

interface Query {
  filters: WorkboxFilters;
  page: number;
}
type Result = { query: Query; page: WorkboxPage | null; error: WorkboxError | null };

/**
 * Server state for the workbox (D9). Access is resolved first from /me and /roles; only an allowed
 * session lists. Each filter, page or retry is a new query object; the previous request is marked
 * stale, never cancelled before its status line: a 403 locks the screen and a 401 ends the session
 * from the status line on, for a stale request exactly as for the current one (D9, D10). A stale
 * request's other answers are dropped. Mount with `key={token}`: nothing outlives the session it
 * was loaded for.
 */
export function useExceptionWorkbox(
  token: string,
  onSessionInvalid: (token: string, correlationId: string | null) => void
) {
  const [accessAttempt, setAccessAttempt] = useState(0);
  const [checked, setChecked] = useState<{ attempt: number; answer: Access } | null>(null);
  const access = checked?.attempt === accessAttempt ? checked.answer : null;
  const [query, setQuery] = useState<Query>({ filters: NO_FILTERS, page: 1 });
  const [result, setResult] = useState<Result | null>(null);
  const [locked, setLocked] = useState<WorkboxError | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  // A ref, not a dependency: locking must not supersede the request whose body names the lookup code.
  const lockedRef = useRef(false);
  const lock = useCallback((error: WorkboxError) => {
    lockedRef.current = true;
    setLocked((held) => (held?.correlationId ? held : error));
  }, []);
  /** Applied for every request, current or stale, as soon as its status line arrives. */
  const onStatus = useCallback(
    (status: number, correlationId: string | null) => {
      if (status === 403) lock(new WorkboxError('forbidden', correlationId ?? ''));
      if (status === 401) sessionInvalid.current(token, correlationId);
    },
    [token, lock]
  );

  useEffect(() => {
    const stale = new AbortController();
    // One lookup code per check, so a 401 on both /me and /roles reports the same one.
    const fallback = clientRequestId();
    loadAccess(token, stale.signal, (status, correlationId) =>
      onStatus(status, status === 401 ? (correlationId ?? fallback) : correlationId)
    ).then((answer) => {
      if (!stale.signal.aborted) setChecked({ attempt: accessAttempt, answer });
    });
    return () => stale.abort();
  }, [token, accessAttempt, onStatus]);

  useEffect(() => {
    if (access !== 'allowed' || lockedRef.current) return;
    const stale = new AbortController();
    fetchWorkbox(token, query.filters, query.page, stale.signal, onStatus).then(
      (page) => {
        if (!stale.signal.aborted) setResult({ query, page, error: null });
      },
      (caught: unknown) => {
        if (caught instanceof WorkboxError && caught.kind === 'forbidden') {
          lock(caught);
          return;
        }
        if (caught instanceof WorkboxError && caught.kind === 'session') {
          sessionInvalid.current(token, caught.correlationId);
          return;
        }
        if (stale.signal.aborted) return;
        const error =
          caught instanceof WorkboxError
            ? caught
            : new WorkboxError('unavailable', clientRequestId());
        setResult({ query, page: null, error });
      }
    );
    return () => stale.abort();
  }, [token, access, query, onStatus, lock]);

  const current = result?.query === query ? result : null;
  const setFilters = useCallback((filters: WorkboxFilters) => setQuery({ filters, page: 1 }), []);
  const setPage = useCallback((page: number) => setQuery((prev) => ({ ...prev, page })), []);
  const retry = useCallback(() => {
    if (access === 'allowed') setQuery((prev) => ({ ...prev }));
    else setAccessAttempt((n) => n + 1);
  }, [access]);

  return {
    access,
    locked,
    filters: query.filters,
    page: query.page,
    setFilters,
    setPage,
    retry,
    loading: access === null || (access === 'allowed' && current === null),
    data: current?.page ?? null,
    error: current?.error ?? null,
  };
}
