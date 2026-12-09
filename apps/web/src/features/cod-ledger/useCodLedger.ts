'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  carrierFromSearch,
  fetchCodLedger,
  validateLedgerPeriod,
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
type Filters = Pick<Query, 'carrier' | 'period'>;

const loadLedger = (token: string, query: Query, signal: AbortSignal) =>
  fetchCodLedger(token, query.carrier, query.page, signal, query.period);

/** The filters of a ledger address: an unknown carrier or an invalid period opens unfiltered. */
export function ledgerFiltersFromSearch(search: string): Filters {
  const params = new URLSearchParams(search);
  const check = validateLedgerPeriod(params.get('from') ?? '', params.get('to') ?? '');
  return { carrier: carrierFromSearch(search), period: check.ok ? check.period : null };
}

/** `search` with the filters set (empty ones removed); unrelated parameters are kept. */
export function ledgerFilterSearch(filters: Filters, search = ''): URLSearchParams {
  const params = new URLSearchParams(search);
  const values = {
    carrier_code: filters.carrier,
    from: filters.period?.from ?? '',
    to: filters.period?.to ?? '',
  };
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params;
}

const filterKey = (filters: Filters) => ledgerFilterSearch(filters).toString();

/**
 * Server state for the COD ledger. Each carrier, period, page or retry is a new query object;
 * requests, aborts and 401 reporting follow {@link useSessionRequest}. The first query's carrier
 * and period come from the address (a dashboard drill-down link, FEAT-DASH-04 D12, or a reload),
 * read from Next's search params, not `window.location`, which still holds the previous address
 * while a client-side navigation renders the new page. A carrier or period change becomes a
 * history entry once it is answered (keyed by its filters, so an answer after a retry counts too),
 * and a new address (link, Back or Forward) replaces the filters; `onRestore` gets them.
 */
export function useCodLedger(
  token: string,
  onSessionInvalid: (session: LedgerSession, correlationId: string | null) => void,
  onRestore: (filters: Filters) => void = () => {}
) {
  const search = useSearchParams()?.toString() ?? '';
  const [query, setQuery] = useState<Query>(() => ({
    ...ledgerFiltersFromSearch(search),
    page: 1,
  }));
  const pendingHistory = useRef<string | null>(null);
  // Addresses this screen pushed itself. Next reports a pushState through its search params a
  // little later, so a filter changed in between (e.g. "Xoá bộ lọc" right after an empty answer)
  // must not be reverted by that late report of our own older write.
  const ownWrites = useRef(new Set<string>());
  const restored = useRef(onRestore);
  useEffect(() => {
    restored.current = onRestore;
  }, [onRestore]);

  const shown = useRef(query);
  useEffect(() => {
    shown.current = query;
  }, [query]);
  // Follow the address when it changes outside this screen's own history writes (a link, or Back
  // and Forward). A late report of an address this screen pushed itself changes nothing, even if
  // the filters moved on meanwhile; other own writes match the shown filters anyway.
  useEffect(() => {
    if (ownWrites.current.delete(search)) return;
    const filters = ledgerFiltersFromSearch(search);
    if (filterKey(shown.current) === filterKey(filters)) return;
    pendingHistory.current = null;
    restored.current(filters);
    setQuery({ ...filters, page: 1 });
  }, [search]);
  useEffect(() => {
    // Next's search params follow Back and Forward too; this also covers a router that does not.
    const restore = () => {
      const filters = ledgerFiltersFromSearch(window.location.search);
      if (filterKey(shown.current) === filterKey(filters)) return;
      pendingHistory.current = null;
      restored.current(filters);
      setQuery({ ...filters, page: 1 });
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  const { loading, data, failure } = useSessionRequest(token, query, loadLedger, onSessionInvalid);

  useEffect(() => {
    // A refused filter stays on screen with its own clear action; only an answered one is history.
    if (!data || pendingHistory.current !== filterKey(query)) return;
    pendingHistory.current = null;
    const url = new URL(window.location.href);
    const next = ledgerFilterSearch(query, url.search).toString();
    url.search = next;
    if (url.href === window.location.href) return;
    ownWrites.current.add(next);
    window.history.pushState(null, '', url);
  }, [data, query]);

  const setFilters = useCallback((filters: Filters) => {
    pendingHistory.current = filterKey(filters);
    setQuery({ ...filters, page: 1 });
  }, []);
  const setCarrier = useCallback(
    (carrier: CarrierFilter) => setFilters({ carrier, period: query.period }),
    [setFilters, query.period]
  );
  const setPeriod = useCallback(
    (period: LedgerPeriodFilter | null) => setFilters({ carrier: query.carrier, period }),
    [setFilters, query.carrier]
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
    setFilters,
    setPage,
    retry,
    loading,
    data,
    failure,
  };
}
