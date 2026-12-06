'use client';

import { useCallback, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  carrierFromSearch,
  fetchCodLedger,
  type CarrierFilter,
  type LedgerPeriodFilter,
} from './cod-ledger-api';
import type { LedgerSession } from './session-end';
import { useSessionRequest } from './useSessionRequest';

interface Query {
  carrier: CarrierFilter;
  page: number;
  period: LedgerPeriodFilter | null;
}

const loadLedger = (token: string, query: Query, signal: AbortSignal) =>
  fetchCodLedger(token, query.carrier, query.page, signal, query.period);

/**
 * Server state for the COD ledger. Each carrier, page or retry is a new query object; requests,
 * aborts and 401 reporting follow {@link useSessionRequest}. The carrier of a dashboard drill-down
 * link (FEAT-DASH-04 D12) is the first query's filter and replaces the filter whenever the link
 * changes. It is read from Next's search params, not `window.location`, which still holds the
 * previous address while a client-side navigation renders the new page.
 */
export function useCodLedger(
  token: string,
  onSessionInvalid: (session: LedgerSession, correlationId: string | null) => void
) {
  const linked = carrierFromSearch(useSearchParams()?.toString() ?? null);
  const [query, setQuery] = useState<Query>({ carrier: linked, page: 1, period: null });
  const [followed, setFollowed] = useState(linked);
  if (linked !== followed) {
    setFollowed(linked);
    setQuery((previous) => ({ ...previous, carrier: linked, page: 1 }));
  }
  const { loading, data, failure } = useSessionRequest(token, query, loadLedger, onSessionInvalid);
  const setCarrier = useCallback(
    (carrier: CarrierFilter) => setQuery((previous) => ({ ...previous, carrier, page: 1 })),
    []
  );
  const setPeriod = useCallback(
    (period: LedgerPeriodFilter | null) =>
      setQuery((previous) => ({ ...previous, period, page: 1 })),
    []
  );
  const setPage = useCallback(
    (page: number) => setQuery((previous) => ({ ...previous, page })),
    []
  );
  const retry = useCallback(() => setQuery((previous) => ({ ...previous })), []);

  return {
    carrier: query.carrier,
    period: query.period,
    page: query.page,
    setCarrier,
    setPeriod,
    setPage,
    retry,
    loading,
    data,
    failure,
  };
}
