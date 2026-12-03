'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ClaimPolicyApiError,
  clientRequestId,
  fetchClaimPolicies,
  isStoredToken,
  type ClaimPolicyFilters,
  type ClaimPolicyPage,
} from './claim-policies-api';

export const NO_FILTERS: ClaimPolicyFilters = { carrier: '', category: '' };

interface Query {
  filters: ClaimPolicyFilters;
  page: number;
}
type Result = { query: Query; page: ClaimPolicyPage | null; error: ClaimPolicyApiError | null };

/**
 * Server state for the claim policy list. Each filter, page or retry is a new query object; the
 * previous request is aborted and its answer dropped, so only the newest query can render (D3).
 * Mount with `key={token}` so a new session starts empty.
 */
export function useClaimPolicies(token: string, onSessionInvalid: (correlationId: string) => void) {
  const [query, setQuery] = useState<Query>({ filters: NO_FILTERS, page: 1 });
  const [result, setResult] = useState<Result | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    const abort = new AbortController();
    // Never read (or refresh after a create) with a token another tab has replaced.
    if (!isStoredToken(token)) {
      const replaced = new ClaimPolicyApiError('session', clientRequestId());
      queueMicrotask(() => {
        if (!abort.signal.aborted) setResult({ query, page: null, error: replaced });
      });
      return () => abort.abort();
    }
    fetchClaimPolicies(token, query.filters, query.page, abort.signal).then(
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
        // SESSION_INVALID or any other 401 drops the stored session before offering login, but
        // only while this token is still the stored one: a newer sign-in in another tab stays.
        if (error.kind === 'session' && isStoredToken(token))
          sessionInvalid.current(error.correlationId);
      }
    );
    return () => abort.abort();
  }, [token, query]);

  const current = result?.query === query ? result : null;
  const setFilters = useCallback(
    (filters: ClaimPolicyFilters) => setQuery({ filters, page: 1 }),
    []
  );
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
