'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CodLedgerApiError,
  clientRequestId,
  fetchCodLedger,
  type CarrierFilter,
  type LedgerPage,
} from './cod-ledger-api';
import { beginLedgerSession, isCurrentSession, type LedgerSession } from './session-end';

interface Query {
  carrier: CarrierFilter;
  page: number;
}
type Failure = { error: CodLedgerApiError; correlationId: string | null };
type Result = { query: Query; page: LedgerPage | null; failure: Failure | null };

/**
 * Server state for the COD ledger. Each carrier, page or retry is a new query object; the previous
 * request is aborted and its answer dropped, so only the newest query renders. Mount with
 * `key={token}` so a new session starts empty. Each request captures the sign-in it started under
 * (token and generation); every callback (answer, status, body) is dropped once that is no longer
 * the current sign-in, even after a same-token re-sign-in. A 401 is reported at its status line
 * with the header id (the page signs out at once), and again with the body's id once read: a
 * request that got a 401 is never aborted, so unmounting on logout cannot cut off the body that
 * names the lookup code.
 */
export function useCodLedger(
  token: string,
  onSessionInvalid: (session: LedgerSession, correlationId: string | null) => void
) {
  const [query, setQuery] = useState<Query>({ carrier: '', page: 1 });
  const [result, setResult] = useState<Result | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    const session = beginLedgerSession(token);
    const abort = new AbortController();
    const live = () => !abort.signal.aborted && isCurrentSession(session);
    let sessionEnded = false;
    fetchCodLedger(token, query.carrier, query.page, abort.signal).then(
      (page) => {
        if (live()) setResult({ query, page, failure: null });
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
        setResult({ query, page: null, failure: { error, correlationId: error.correlationId } });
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
  }, [token, query]);

  const current = result?.query === query ? result : null;
  const setCarrier = useCallback((carrier: CarrierFilter) => setQuery({ carrier, page: 1 }), []);
  const setPage = useCallback(
    (page: number) => setQuery((previous) => ({ ...previous, page })),
    []
  );
  const retry = useCallback(() => setQuery((previous) => ({ ...previous })), []);

  return {
    carrier: query.carrier,
    page: query.page,
    setCarrier,
    setPage,
    retry,
    loading: current === null,
    data: current?.page ?? null,
    failure: current?.failure ?? null,
  };
}
