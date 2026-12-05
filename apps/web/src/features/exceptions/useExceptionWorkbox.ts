'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Access } from './access-check';
import type { WorkboxError, WorkboxFilters, WorkboxPage } from './exceptions-api';
import type { Lookup } from './session-end';
import { type DenialHandlers, type Locked, checkAccess, nextLock, sendList } from './status-line';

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
  onSessionInvalid: (token: string, report: Lookup) => void
) {
  const [accessAttempt, setAccessAttempt] = useState(0);
  const [checked, setChecked] = useState<{
    attempt: number;
    answer: Access;
    error: WorkboxError | null;
    userId: string | null;
  } | null>(null);
  const access = checked?.attempt === accessAttempt ? checked.answer : null;
  const [query, setQuery] = useState<Query>({ filters: NO_FILTERS, page: 1 });
  const [result, setResult] = useState<Result | null>(null);
  const [locked, setLocked] = useState<Locked | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  // A ref, not a dependency: locking must not supersede the request whose body names the lookup code.
  const lockedRef = useRef(false);
  /** Every 401 and 403, status line or body, of every request (list, /me, /roles) goes here. */
  const handlers = useMemo<DenialHandlers>(
    () => ({
      lock: (next) => {
        lockedRef.current = true;
        setLocked((held) => nextLock(held, next));
      },
      endSession: (lookup) => sessionInvalid.current(token, lookup),
    }),
    [token]
  );

  useEffect(() => {
    const stale = new AbortController();
    // /me and /roles are two requests, each with its own request id and fallback; like the list, a
    // 401 or 403 applies to its own request even when stale, as soon as that request's status line
    // and then its body arrive, never after the other request (D9, D10, review round 7).
    checkAccess(token, stale.signal, handlers).then(({ answer, error, userId }) => {
      if (!stale.signal.aborted)
        setChecked({ attempt: accessAttempt, answer, error, userId: userId ?? null });
    });
    return () => stale.abort();
  }, [token, accessAttempt, handlers]);

  useEffect(() => {
    if (access !== 'allowed' || lockedRef.current) return;
    const stale = new AbortController();
    sendList(token, query.filters, query.page, stale.signal, handlers).then((outcome) => {
      if (outcome && !stale.signal.aborted) setResult({ query, ...outcome });
    });
    return () => stale.abort();
  }, [token, access, query, handlers]);

  const current = result?.query === query ? result : null;
  const setFilters = useCallback((filters: WorkboxFilters) => setQuery({ filters, page: 1 }), []);
  const setPage = useCallback((page: number) => setQuery((prev) => ({ ...prev, page })), []);
  const retry = useCallback(() => {
    if (access === 'allowed') setQuery((prev) => ({ ...prev }));
    else setAccessAttempt((n) => n + 1);
  }, [access]);

  return {
    access,
    /** The access check's failure with its lookup code (review round 6). */
    accessError: access !== null ? (checked?.error ?? null) : null,
    locked: locked?.error ?? null,
    /** The signed-in user's id once access is allowed, for the "Tôi phụ trách" owner filter. */
    userId: access === 'allowed' ? (checked?.userId ?? null) : null,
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
