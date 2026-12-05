'use client';

import { useEffect, useRef, useState } from 'react';
import { CodLedgerApiError, clientRequestId } from './cod-ledger-api';
import { beginLedgerSession, isCurrentSession, type LedgerSession } from './session-end';

export type Failure = { error: CodLedgerApiError; correlationId: string | null };
type Result<Q, T> = { query: Q; data: T | null; failure: Failure | null };

/**
 * One session-bound read per query object (FEAT-COD-01 D14), shared by the COD ledger and the
 * FEAT-DASH-04 dashboard. A new query object (filter, page or retry) aborts the previous request
 * and drops its answer, so only the newest query renders; `load` must be stable. Mount with
 * `key={token}` so a new session starts empty. Each request captures the sign-in it started under
 * (token and generation); every callback (answer, status, body) is dropped once that is no longer
 * the current sign-in, even after a same-token re-sign-in. A 401 is reported at its status line
 * with the header id (the page signs out at once), and again with the body's id once read: a
 * request that got a 401 is never aborted, so unmounting on logout cannot cut off the body that
 * names the lookup code.
 */
export function useSessionRequest<Q, T>(
  token: string,
  query: Q,
  load: (token: string, query: Q, signal: AbortSignal) => Promise<T>,
  onSessionInvalid: (session: LedgerSession, correlationId: string | null) => void
) {
  const [result, setResult] = useState<Result<Q, T> | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    const session = beginLedgerSession(token);
    const abort = new AbortController();
    const live = () => !abort.signal.aborted && isCurrentSession(session);
    let sessionEnded = false;
    load(token, query, abort.signal).then(
      (data) => {
        if (live()) setResult({ query, data, failure: null });
      },
      (caught: unknown) => {
        if (!isCurrentSession(session)) return;
        if (
          caught instanceof CodLedgerApiError &&
          (caught.kind === 'session' || caught.kind === 'stale-session')
        ) {
          // A 401 ends the session even when it answered a superseded request.
          sessionEnded = true;
          sessionInvalid.current(session, caught.correlationId);
          void caught.details.then((correlationId) => {
            if (isCurrentSession(session)) sessionInvalid.current(session, correlationId);
          });
          return;
        }
        if (abort.signal.aborted) return;
        const error =
          caught instanceof CodLedgerApiError
            ? caught
            : new CodLedgerApiError('unavailable', clientRequestId());
        // The status decides the state at once (a 403 locks before its body arrives).
        setResult({ query, data: null, failure: { error, correlationId: error.correlationId } });
        void error.details.then((correlationId) => {
          if (!live()) return;
          setResult((now) =>
            now?.failure?.error === error ? { ...now, failure: { error, correlationId } } : now
          );
        });
      }
    );
    return () => {
      if (!sessionEnded) abort.abort();
    };
  }, [token, query, load]);

  const current = result?.query === query ? result : null;
  return {
    loading: current === null,
    data: current?.data ?? null,
    failure: current?.failure ?? null,
  };
}
