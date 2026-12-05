'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import {
  PAGE_SIZE,
  RawImportApiError,
  fetchRawImports,
  type RawImportPage,
  type SourceFilter,
} from './raw-imports-api';

interface Query {
  source: SourceFilter;
  offset: number;
}
type Result = { query: Query; page: RawImportPage | null; error: RawImportApiError | null };

/**
 * Server state for the raw file list (FEAT-IMP-01 D21). Every filter, page, retry or reload is a
 * new query object; the previous request is aborted and only the newest query renders. Mount with
 * `key={token}` so a new session starts empty. Failures go to `onFailure` too, so the screen can
 * lock on 403 and sign out on 401.
 */
export function useRawImportList(token: string, onFailure: (error: RawImportApiError) => void) {
  const [query, setQuery] = useState<Query>({ source: '', offset: 0 });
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

  const current = result?.query === query ? result : null;
  const setSource = useCallback((source: SourceFilter) => setQuery({ source, offset: 0 }), []);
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
