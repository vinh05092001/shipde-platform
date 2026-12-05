'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BatchReadError } from './batch-api';

type Result<T> = { query: object; data: T | null; failure: BatchReadError | null };

/**
 * One panel's read (D25). `load` is rebuilt by the caller for each period, batch or page; every new
 * query (or retry) aborts the previous request and only the current query's answer renders. A 401
 * calls `onSession` once, so the screen can end the session.
 */
export function useBatchRead<T>(
  load: ((signal: AbortSignal) => Promise<T>) | null,
  onSession: () => void
) {
  const [query, setQuery] = useState<object>({});
  const [result, setResult] = useState<Result<T> | null>(null);
  const session = useRef(onSession);
  useEffect(() => {
    session.current = onSession;
  }, [onSession]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `query` is the retry trigger.
  useEffect(() => {
    if (!load) return;
    const abort = new AbortController();
    const asked = query;
    load(abort.signal).then(
      (data) => {
        if (!abort.signal.aborted) setResult({ query: asked, data, failure: null });
      },
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        const failure =
          caught instanceof BatchReadError ? caught : new BatchReadError('unavailable', null);
        if (failure.kind === 'session') session.current();
        setResult({ query: asked, data: null, failure });
      }
    );
    return () => abort.abort();
  }, [load, query]);

  // A new `load` resets the query so an older answer can never pass as the current one.
  const [seen, setSeen] = useState(() => load);
  if (seen !== load) {
    setSeen(() => load);
    setQuery({});
  }
  const current = result?.query === query && seen === load ? result : null;
  const retry = useCallback(() => setQuery({}), []);
  return {
    loading: load !== null && current === null,
    data: current?.data ?? null,
    failure: current?.failure ?? null,
    retry,
  };
}
