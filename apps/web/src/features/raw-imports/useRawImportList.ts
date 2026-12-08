'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import {
  PAGE_SIZE,
  RawImportApiError,
  fetchRawImports,
  isRawSourceType,
  type RawImportPage,
  type SourceFilter,
} from './raw-imports-api';

interface Query {
  source: SourceFilter;
  offset: number;
}
type Result = { query: Query; page: RawImportPage | null; error: RawImportApiError | null };

/** The URL parameter that keeps the source filter; unknown values open the whole list. */
const SOURCE_PARAM = 'source_type';
function sourceFromSearch(search: string): SourceFilter {
  const value = new URLSearchParams(search).get(SOURCE_PARAM);
  return isRawSourceType(value) ? value : '';
}

/**
 * Server state for the raw file list (FEAT-IMP-01 D21). Every filter, page, retry or reload is a
 * new query object; the previous request is aborted and only the newest query renders. Mount with
 * `key={token}` so a new session starts empty. Failures go to `onFailure` too, so the screen can
 * lock on 403 and sign out on 401. The source filter is read from `?source_type=`; an answered
 * filter change becomes a history entry (other parameters kept) and Back/Forward restore it.
 */
export function useRawImportList(token: string, onFailure: (error: RawImportApiError) => void) {
  const searchParams = useSearchParams();
  const [query, setQuery] = useState<Query>(() => ({
    source: sourceFromSearch(searchParams?.toString() ?? ''),
    offset: 0,
  }));
  // The source filter waiting for an answer. A retry is a new query object with the same source,
  // so the pending entry is keyed by the source and a retried answer still writes the URL.
  const pendingHistory = useRef<SourceFilter | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const failure = useRef(onFailure);
  useEffect(() => {
    failure.current = onFailure;
  }, [onFailure]);

  useEffect(() => {
    const abort = new AbortController();
    fetchRawImports(token, query.source, query.offset, abort.signal).then(
      (page) => {
        if (!abort.signal.aborted) setResult({ query, page, error: null });
      },
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        const error =
          caught instanceof RawImportApiError
            ? caught
            : new RawImportApiError('unavailable', clientRequestId());
        setResult({ query, page: null, error });
        failure.current(error);
      }
    );
    return () => abort.abort();
  }, [token, query]);

  useEffect(() => {
    const restore = () => {
      pendingHistory.current = null;
      setQuery({ source: sourceFromSearch(window.location.search), offset: 0 });
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  const current = result?.query === query ? result : null;

  useEffect(() => {
    // A refused filter stays on screen with its own clear action; only an answered one is history.
    if (!current?.page || pendingHistory.current !== query.source) return;
    pendingHistory.current = null;
    const url = new URL(window.location.href);
    if (query.source) url.searchParams.set(SOURCE_PARAM, query.source);
    else url.searchParams.delete(SOURCE_PARAM);
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
  }, [current, query]);

  const setSource = useCallback((source: SourceFilter) => {
    pendingHistory.current = source;
    setQuery({ source, offset: 0 });
  }, []);
  const nextPage = useCallback(() => setQuery((q) => ({ ...q, offset: q.offset + PAGE_SIZE })), []);
  const previousPage = useCallback(
    () => setQuery((q) => ({ ...q, offset: Math.max(0, q.offset - PAGE_SIZE) })),
    []
  );
  const retry = useCallback(() => setQuery((q) => ({ ...q })), []);
  const reload = useCallback(() => setQuery((q) => ({ ...q, offset: 0 })), []);

  return {
    source: query.source,
    offset: query.offset,
    setSource,
    nextPage,
    previousPage,
    retry,
    reload,
    loading: current === null,
    page: current?.page ?? null,
    error: current?.error ?? null,
  };
}
