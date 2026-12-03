'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CodLedgerApiError,
  clientRequestId,
  fetchCodLedger,
  type CarrierFilter,
  type LedgerPage,
} from './cod-ledger-api';

interface Query {
  carrier: CarrierFilter;
  page: number;
}
type Failure = { error: CodLedgerApiError; correlationId: string | null };
type Result = { query: Query; page: LedgerPage | null; failure: Failure | null };

/**
 * Server state for the COD ledger. Each carrier, page or retry is a new query object; the previous
 * request is aborted and its answer dropped, so only the newest query renders. Nothing is kept in
 * module memory: mount with `key={token}` so a new session starts empty.
 */
export function useCodLedger(
  token: string,
  onSessionInvalid: (correlationId: Promise<string>) => void
) {
  const [query, setQuery] = useState<Query>({ carrier: '', page: 1 });
  const [result, setResult] = useState<Result | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    const abort = new AbortController();
    fetchCodLedger(token, query.carrier, query.page, abort.signal).then(
      (page) => {
        if (!abort.signal.aborted) setResult({ query, page, failure: null });
      },
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        const error =
          caught instanceof CodLedgerApiError
            ? caught
            : new CodLedgerApiError('unavailable', clientRequestId());
        // The status decides the state at once (a 403 locks before its body arrives).
        setResult({ query, page: null, failure: { error, correlationId: error.correlationId } });
        if (error.kind === 'session') sessionInvalid.current(error.details);
        void error.details.then((correlationId) => {
          if (abort.signal.aborted) return;
          setResult((now) =>
            now?.failure?.error === error ? { ...now, failure: { error, correlationId } } : now
          );
        });
      }
    );
    return () => abort.abort();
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
