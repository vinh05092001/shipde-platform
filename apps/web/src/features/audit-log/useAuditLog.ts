'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuditLogItem } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { AuditLogError, fetchAuditLogs, type AuditFilters } from './api';

export interface AuditView {
  /** null until the first page of the current load arrives. */
  items: AuditLogItem[] | null;
  nextCursor: string | null;
  /** Correlation ID of the latest successful read, for support. */
  correlationId: string | null;
  /** Failure that hides the list (first page): unavailable or a refused filter. */
  error: AuditLogError | null;
  /** Failure while loading more: entries already shown stay visible. */
  moreError: AuditLogError | null;
  loadingMore: boolean;
  /** Set when a refused continuation made the list restart at the first page. */
  restarted: boolean;
}

const EMPTY: AuditView = {
  items: null,
  nextCursor: null,
  correlationId: null,
  error: null,
  moreError: null,
  loadingMore: false,
  restarted: false,
};

const toError = (error: unknown) =>
  error instanceof AuditLogError ? error : new AuditLogError('unavailable');

/** Append entries in order, keeping the first copy of every event ID. */
export function mergeUnique(shown: AuditLogItem[], incoming: AuditLogItem[]): AuditLogItem[] {
  const known = new Set(shown.map((item) => item.id));
  const merged = [...shown];
  for (const item of incoming) {
    if (known.has(item.id)) continue;
    known.add(item.id);
    merged.push(item);
  }
  return merged;
}

/**
 * Server state of the shop's audit log. Mount with `key` = the stored session token, so another
 * session or shop starts empty. A 401 or 403 locks the screen as soon as its status line arrives,
 * even when the request was already superseded, provided its token is still the stored one.
 */
export function useAuditLog(token: string, filters: AuditFilters) {
  const [view, setView] = useState<AuditView>(EMPTY);
  const [lock, setLock] = useState<AuditLogError | null>(null);
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  const more = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const { entityType, action } = filters;

  const onLock = useCallback(
    (error: AuditLogError) => {
      if (storedSessionToken() !== token) return;
      locked.current = true;
      more.current?.abort();
      setView(EMPTY);
      setLock((prev) => prev ?? error);
    },
    [token]
  );
  const current = useCallback(
    (signal: AbortSignal, version: number) =>
      !signal.aborted &&
      !locked.current &&
      version === generation.current &&
      storedSessionToken() === token,
    [token]
  );

  useEffect(() => {
    generation.current += 1;
    more.current?.abort();
    if (locked.current) return;
    const version = generation.current;
    const abort = new AbortController();
    const query = { entityType, action };
    void fetchAuditLogs(token, query, null, onLock, abort.signal).then(
      (page) => {
        if (!current(abort.signal, version)) return;
        setView((prev) => ({
          ...EMPTY,
          restarted: prev.restarted,
          items: mergeUnique([], page.items),
          nextCursor: page.nextCursor,
          correlationId: page.correlationId,
        }));
      },
      (caught: unknown) => {
        if (!current(abort.signal, version)) return;
        setView({ ...EMPTY, error: toError(caught) });
      }
    );
    return () => abort.abort();
  }, [token, entityType, action, reload, current, onLock]);

  useEffect(() => () => more.current?.abort(), []);

  /** Start again from the newest entries (after a failure, or on request). */
  const refresh = useCallback(() => {
    if (locked.current) return;
    setView(EMPTY);
    setReload((value) => value + 1);
  }, []);

  const loadMore = useCallback(() => {
    const cursor = view.nextCursor;
    if (locked.current || !cursor || view.loadingMore || !view.items) return;
    const version = generation.current;
    const abort = new AbortController();
    more.current = abort;
    setView((prev) => ({ ...prev, loadingMore: true, moreError: null }));
    void fetchAuditLogs(token, { entityType, action }, cursor, onLock, abort.signal).then(
      (page) => {
        if (!current(abort.signal, version)) return;
        setView((prev) => ({
          ...prev,
          items: mergeUnique(prev.items ?? [], page.items),
          nextCursor: page.nextCursor,
          correlationId: page.correlationId,
          loadingMore: false,
          restarted: false,
        }));
      },
      (caught: unknown) => {
        if (!current(abort.signal, version)) return;
        const error = toError(caught);
        if (error.kind === 'invalid_page') {
          setView({ ...EMPTY, restarted: true });
          setReload((value) => value + 1);
        } else {
          setView((prev) => ({ ...prev, loadingMore: false, moreError: error }));
        }
      }
    );
  }, [token, entityType, action, view.nextCursor, view.loadingMore, view.items, current, onLock]);

  const loading = !lock && !view.error && view.items === null;
  return { view, lock, loading, refresh, loadMore };
}
