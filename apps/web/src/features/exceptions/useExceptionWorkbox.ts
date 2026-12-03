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
 * session lists. Each filter, page or retry is a new query object; the previous request is aborted
 * and its answer dropped. A 403 locks the screen and a 401 ends the session from the status line
 * on, even when it answered a superseded request. A 401's body is still read (never aborted) only to
 * report its correlation id. Mount with `key={token}`: nothing outlives the session it was loaded
 * for.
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

  useEffect(() => {
    const abort = new AbortController();
    let settled = false;
    loadAccess(token, abort.signal).then(
      (answer) => {
        settled = true;
        if (abort.signal.aborted) return;
        setChecked({ attempt: accessAttempt, answer });
        if (answer === 'session') sessionInvalid.current(token, clientRequestId());
      },
      () => undefined
    );
    // Only an unanswered check is cancelled; an answered one has nothing left to stop.
    return () => {
      if (!settled) abort.abort();
    };
  }, [token, accessAttempt]);

  // A ref, not a dependency: locking must not abort the request whose body names the lookup code.
  const lockedRef = useRef(false);
  useEffect(() => {
    if (access !== 'allowed' || lockedRef.current) return;
    const abort = new AbortController();
    // Once a 401 status line arrived the request is no longer cancelled: its body carries the
    // correlation id the sign-in panel shows after the session ends.
    let sessionEnded = false;
    const lock = (error: WorkboxError) => {
      lockedRef.current = true;
      setLocked((held) => (held?.correlationId ? held : error));
    };
    fetchWorkbox(token, query.filters, query.page, abort.signal, (status, correlationId) => {
      if (status === 403) lock(new WorkboxError('forbidden', ''));
      if (status === 401) {
        sessionEnded = true;
        sessionInvalid.current(token, correlationId);
      }
    }).then(
      (page) => {
        if (!abort.signal.aborted) setResult({ query, page, error: null });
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
        if (abort.signal.aborted) return;
        const error =
          caught instanceof WorkboxError
            ? caught
            : new WorkboxError('unavailable', clientRequestId());
        setResult({ query, page: null, error });
      }
    );
    return () => {
      if (!sessionEnded) abort.abort();
    };
  }, [token, access, query]);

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
