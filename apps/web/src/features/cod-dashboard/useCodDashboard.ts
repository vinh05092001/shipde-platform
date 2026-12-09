'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { LedgerSession } from '@/features/cod-ledger/session-end';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import {
  fetchCodDashboard,
  queryFromSearch,
  querySearch,
  type DashboardQuery,
} from './cod-dashboard-api';

const DEFAULT_QUERY: DashboardQuery = { from: '', to: '', carrier: '' };

/**
 * Server state for the Batch/COD dashboard. The first query is read from the URL; with no window
 * there the server's default applies (D10). Each apply, reset or retry is a new query object,
 * handled as the COD ledger's requests are (aborts, 401 reporting, sign-in generations). An
 * answered apply or reset becomes a history entry, and Back/Forward restore that query.
 */
export function useCodDashboard(
  token: string,
  onSessionInvalid: (session: LedgerSession, correlationId: string | null) => void,
  onRestore: () => void
) {
  const searchParams = useSearchParams();
  const [query, setQuery] = useState<DashboardQuery>(() =>
    queryFromSearch(searchParams?.toString() ?? '')
  );
  // The applied filters waiting for an answer, as their URL form: a retry is a new query object
  // with the same filters, so its answer still writes the URL.
  const pendingHistory = useRef<string | null>(null);
  const restored = useRef(onRestore);
  useEffect(() => {
    restored.current = onRestore;
  }, [onRestore]);
  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    fetchCodDashboard,
    onSessionInvalid
  );

  useEffect(() => {
    const restore = () => {
      pendingHistory.current = null;
      restored.current();
      setQuery(queryFromSearch(window.location.search));
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  useEffect(() => {
    // A rejected window stays editable on screen; only an answered query becomes history.
    if (!data || pendingHistory.current !== querySearch(query).toString()) return;
    pendingHistory.current = null;
    const url = new URL(window.location.href);
    url.search = querySearch(query, url.search).toString();
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
  }, [data, query]);

  const apply = useCallback((next: DashboardQuery) => {
    const applied = { ...next };
    pendingHistory.current = querySearch(applied).toString();
    setQuery(applied);
  }, []);
  const reset = useCallback(() => apply(DEFAULT_QUERY), [apply]);
  const retry = useCallback(() => setQuery((previous) => ({ ...previous })), []);
  return { query, apply, reset, retry, loading, data, failure };
}
