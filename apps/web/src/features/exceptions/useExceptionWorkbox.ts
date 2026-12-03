'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { loadAccess, type Access } from './access-check';
import {
  WorkboxError,
  clientRequestId,
  fetchWorkbox,
  type WorkboxFilters,
  type WorkboxPage,
} from './exceptions-api';
import { replacesLookup, type Lookup } from './session-end';

export const NO_FILTERS: WorkboxFilters = { type: '', status: '' };

interface Query {
  filters: WorkboxFilters;
  page: number;
}
type Result = { query: Query; page: WorkboxPage | null; error: WorkboxError | null };
type Locked = { error: WorkboxError; lookup: Lookup };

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
  /**
   * The first 403 owns the lock; its lookup code changes only as `replacesLookup` allows (D10: same
   * request, body over header over client fallback), so the body's id replaces the status line's.
   */
  const lock = useCallback((request: string, error: WorkboxError) => {
    lockedRef.current = true;
    const lookup = { request, correlationId: error.correlationId || null, source: error.source };
    setLocked((held) => (held && !replacesLookup(held.lookup, lookup) ? held : { error, lookup }));
  }, []);
  /**
   * The status-line handler for one request, applied whether it is current or stale. `fallback`
   * is the client code a 401 reports when the header has none (the access check reads no body).
   */
  const statusFor = useCallback(
    (request: string, fallback: string | null = null) =>
      (status: number, header: string | null) => {
        if (status === 403)
          lock(request, new WorkboxError('forbidden', header ?? '', header ? 'header' : 'client'));
        if (status === 401) {
          const correlationId = header ?? fallback;
          const source = header !== null ? 'header' : 'client';
          sessionInvalid.current(token, { request, correlationId, source });
        }
      },
    [token, lock]
  );

  useEffect(() => {
    const stale = new AbortController();
    // /me and /roles are two requests: loadAccess gives each its own request id and fallback.
    // Like the list, a 401 or 403 body applies to its own request even when stale (D9, D10), as
    // soon as that request's body is read, never after the other request (review round 7).
    const deny = (status: 401 | 403, request: string, error: WorkboxError) => {
      const { correlationId, source } = error;
      if (status === 403) lock(request, error);
      else sessionInvalid.current(token, { request, correlationId, source });
    };
    loadAccess(token, stale.signal, statusFor, deny).then(({ answer, error }) => {
      if (!stale.signal.aborted) setChecked({ attempt: accessAttempt, answer, error });
    });
    return () => stale.abort();
  }, [token, accessAttempt, statusFor, lock]);

  useEffect(() => {
    if (access !== 'allowed' || lockedRef.current) return;
    const stale = new AbortController();
    const request = clientRequestId();
    fetchWorkbox(token, query.filters, query.page, stale.signal, statusFor(request)).then(
      (page) => {
        if (!stale.signal.aborted) setResult({ query, page, error: null });
      },
      (caught: unknown) => {
        if (caught instanceof WorkboxError && caught.kind === 'forbidden') {
          lock(request, caught);
          return;
        }
        if (caught instanceof WorkboxError && caught.kind === 'session') {
          const { correlationId, source } = caught;
          sessionInvalid.current(token, { request, correlationId, source });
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
  }, [token, access, query, statusFor, lock]);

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
