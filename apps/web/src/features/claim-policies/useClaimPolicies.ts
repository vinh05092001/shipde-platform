'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  ClaimPolicyApiError,
  clientRequestId,
  fetchClaimPolicies,
  filterSearch,
  filtersFromSearch,
  type ClaimPolicyFilters,
  type ClaimPolicyPage,
} from './claim-policies-api';
import type { SessionOwner } from './session-request';

export const NO_FILTERS: ClaimPolicyFilters = { carrier: '', category: '' };

interface Query {
  filters: ClaimPolicyFilters;
  page: number;
}
type Result = { query: Query; page: ClaimPolicyPage | null; error: ClaimPolicyApiError | null };

/**
 * Server state for the claim policy list. Each filter, page or retry is a new query object; the
 * previous request is aborted and its answer dropped, so only the newest query can render (D3).
 * Mount with `key={token}` so a new session starts empty; `owner` is the token AND shop it mounted
 * for, so no answer for another shop under the same token is shown (D22). The filters are read
 * from the URL (`carrier_code`, `claim_category`); an answered filter change becomes a history entry
 * (other parameters kept) and Back/Forward restore it on page 1.
 */
export function useClaimPolicies(
  owner: SessionOwner | null,
  onSessionInvalid: (correlationId: string) => void
) {
  const searchParams = useSearchParams();
  const [query, setQuery] = useState<Query>(() => ({
    filters: filtersFromSearch(searchParams?.toString() ?? ''),
    page: 1,
  }));
  // The filters waiting for an answer, as their URL form: a retry is a new query object with the
  // same filters, so its answer still writes the URL.
  const pendingHistory = useRef<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    const abort = new AbortController();
    // sessionRequest never reads (or refreshes after a create) for an owner (token or shop)
    // another tab has replaced; that answer comes back as a `replaced` error.
    fetchClaimPolicies(owner, query.filters, query.page, abort.signal).then(
      (page) => {
        if (!abort.signal.aborted) setResult({ query, page, error: null });
      },
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        const error =
          caught instanceof ClaimPolicyApiError
            ? caught
            : new ClaimPolicyApiError('unavailable', clientRequestId());
        setResult({ query, page: null, error });
        // `session` is a 401 for the token that is still stored (sessionRequest checked); it
        // drops the session before offering login. A replaced token keeps the newer sign-in.
        if (error.kind === 'session') sessionInvalid.current(error.correlationId);
      }
    );
    return () => abort.abort();
  }, [owner, query]);

  useEffect(() => {
    const restore = () => {
      pendingHistory.current = null;
      setQuery({ filters: filtersFromSearch(window.location.search), page: 1 });
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  const current = result?.query === query ? result : null;

  useEffect(() => {
    // A refused filter stays on screen with its own clear action; only an answered one is history.
    if (!current?.page || pendingHistory.current !== filterSearch(query.filters).toString()) return;
    pendingHistory.current = null;
    const url = new URL(window.location.href);
    url.search = filterSearch(query.filters, url.search).toString();
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
  }, [current, query]);

  const setFilters = useCallback((filters: ClaimPolicyFilters) => {
    pendingHistory.current = filterSearch(filters).toString();
    setQuery({ filters, page: 1 });
  }, []);
  const setPage = useCallback(
    (page: number) => setQuery((previous) => ({ ...previous, page })),
    []
  );
  const retry = useCallback(() => setQuery((previous) => ({ ...previous })), []);

  return {
    filters: query.filters,
    page: query.page,
    setFilters,
    setPage,
    retry,
    loading: current === null,
    data: current?.page ?? null,
    error: current?.error ?? null,
  };
}
