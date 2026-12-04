'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RawImport, RawImportLineageView } from '@shipde/contracts';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import { fetchLineage, supersedeRawImport } from './raw-import-lineage';
import { RawImportApiError } from './raw-imports-api';

/** The opened file; `seed` is a view the supersede answer already returned, so nothing is read. */
interface Query {
  record: RawImport;
  seed?: RawImportLineageView;
}
type Result = { query: Query; view: RawImportLineageView | null; error: RawImportApiError | null };

/** A replace command, frozen at submit (D27). */
export interface Command {
  current: RawImport;
  replacement: RawImport;
}
export type CommandStatus =
  | { kind: 'idle' }
  | { kind: 'running'; command: Command }
  | { kind: 'done'; command: Command; replayed: boolean; revision: number }
  | { kind: 'failed'; command: Command; error: RawImportApiError };

const asApiError = (caught: unknown) =>
  caught instanceof RawImportApiError
    ? caught
    : new RawImportApiError('unavailable', clientRequestId());

/** Answers after which the history on screen may be out of date, so it is read again (D27). */
const RELOAD_AFTER = new Set(['already-superseded', 'already-in-lineage', 'unconfirmed']);

/**
 * The revision history panel and its replace command (FEAT-IMP-01 B3, D26 to D28). Every open,
 * retry or reload is a new query object; the previous read is aborted and only the newest query
 * renders. Failures also go to `onFailure` (403 locks the screen, 401 signs out per D22).
 */
export function useRawImportLineage(token: string, onFailure: (error: RawImportApiError) => void) {
  const [query, setQuery] = useState<Query | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [command, setCommand] = useState<CommandStatus>({ kind: 'idle' });
  const running = useRef(false);
  const failure = useRef(onFailure);
  useEffect(() => {
    failure.current = onFailure;
  }, [onFailure]);

  useEffect(() => {
    if (!query || query.seed) return;
    const abort = new AbortController();
    fetchLineage(token, query.record.id, abort.signal).then(
      (view) => {
        if (!abort.signal.aborted) setResult({ query, view, error: null });
      },
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        const error = asApiError(caught);
        setResult({ query, view: null, error });
        failure.current(error);
      }
    );
    return () => abort.abort();
  }, [token, query]);

  const open = useCallback((record: RawImport) => {
    if (running.current) return;
    setCommand({ kind: 'idle' });
    setQuery({ record });
  }, []);
  const close = useCallback(() => {
    if (running.current) return;
    setCommand({ kind: 'idle' });
    setQuery(null);
  }, []);
  const reload = useCallback(() => setQuery((q) => (q ? { record: q.record } : q)), []);

  const supersede = useCallback(
    (next: Command) => {
      if (running.current) return;
      running.current = true;
      setCommand({ kind: 'running', command: next });
      supersedeRawImport(token, next.current.id, next.replacement.id)
        .then(
          ({ view, replayed }) => {
            setCommand({ kind: 'done', command: next, replayed, revision: view.revision });
            setQuery({ record: next.replacement, seed: view });
          },
          (caught: unknown) => {
            const error = asApiError(caught);
            setCommand({ kind: 'failed', command: next, error });
            if (RELOAD_AFTER.has(error.kind)) setQuery({ record: next.current });
            failure.current(error);
          }
        )
        .finally(() => {
          running.current = false;
        });
    },
    [token]
  );

  const current = query && !query.seed && result?.query === query ? result : null;
  return {
    record: query?.record ?? null,
    view: query?.seed ?? current?.view ?? null,
    error: current?.error ?? null,
    loading: query !== null && !query.seed && current === null,
    command,
    busy: command.kind === 'running',
    open,
    close,
    reload,
    supersede,
  };
}
