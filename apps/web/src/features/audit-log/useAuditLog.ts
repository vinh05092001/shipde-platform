'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  AuditLogError,
  auditFilterParams,
  fetchAuditLogs,
  readAuditFilters,
  type AuditEntry,
  type AuditFilters,
} from './api';

export interface AuditView {
  /** null until the first page of the current load arrives. */
  items: AuditEntry[] | null;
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
  /** The load (filters and submission count) this view belongs to; another load shows nothing of it. */
  load: string | null;
}

const NO_FILTERS: AuditFilters = { entityType: null, action: null };

const EMPTY: AuditView = {
  items: null,
  nextCursor: null,
  correlationId: null,
  error: null,
  moreError: null,
  loadingMore: false,
  restarted: false,
  load: null,
};

const toError = (error: unknown) =>
  error instanceof AuditLogError ? error : new AuditLogError('unavailable');

/** Append entries in order, keeping the first copy of every event ID. */
export function mergeUnique(shown: AuditEntry[], incoming: AuditEntry[]): AuditEntry[] {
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
 * Server state of the shop's audit log and its applied filters. Mount with `key` = the stored
 * session token, so another session or shop starts empty. Every accepted submission (Lọc, Enter,
 * Xóa bộ lọc, Tải lại, a cursor restart) counts as a new load, even with the same filters (D10.5). A 401 or 403 locks the screen as soon as its status line arrives,
 * even when the request was already superseded, provided its token is still the stored one.
 */
export function useAuditLog(token: string) {
  const [view, setView] = useState<AuditView>(EMPTY);
  const [lock, setLock] = useState<AuditLogError | null>(null);
  // The screen mounts only in the browser (the stored token is null while rendering on the
  // server), so the page address is readable here: a filtered URL opens already filtered.
  const [query, setQuery] = useState(() => ({
    filters: typeof window === 'undefined' ? NO_FILTERS : readAuditFilters(window.location.search),
    submission: 0,
  }));
  const { filters, submission } = query;
  const generation = useRef(0);
  const more = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const { entityType, action } = filters;
  // A view from another submission is never shown or continued: from the render that submits a
  // filter (new or the same), the list is empty and loading, so no old cursor or alert survives.
  const load = JSON.stringify([entityType, action, submission]);
  const shown = useMemo<AuditView>(
    () => (view.load === load ? view : { ...EMPTY, restarted: view.restarted }),
    [view, load]
  );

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
          load,
        }));
      },
      (caught: unknown) => {
        if (!current(abort.signal, version)) return;
        setView({ ...EMPTY, error: toError(caught), load });
      }
    );
    return () => abort.abort();
  }, [token, entityType, action, submission, load, current, onLock]);

  useEffect(() => () => more.current?.abort(), []);

  // Back and Forward restore the filters recorded in the page address as a new first-page load.
  useEffect(() => {
    const restore = () => {
      if (locked.current) return;
      setView(EMPTY);
      setQuery((prev) => ({
        filters: readAuditFilters(window.location.search),
        submission: prev.submission + 1,
      }));
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  /** Apply filters as a new submission: always a fresh first page, even for the same filters. */
  const apply = useCallback((next: AuditFilters) => {
    if (locked.current) return;
    // Record the filters in the page address (one history entry per change, unrelated
    // parameters kept) so reload, Back and Forward reopen the same list.
    const url = new URL(window.location.href);
    url.search = auditFilterParams(next, url.search).toString();
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
    setView(EMPTY);
    setQuery((prev) => ({ filters: next, submission: prev.submission + 1 }));
  }, []);

  /** Start again from the newest entries (after a failure, or on request). */
  const refresh = useCallback(() => {
    if (locked.current) return;
    setView(EMPTY);
    setQuery((prev) => ({ ...prev, submission: prev.submission + 1 }));
  }, []);

  const loadMore = useCallback(() => {
    const cursor = shown.nextCursor;
    if (locked.current || !cursor || shown.loadingMore || !shown.items) return;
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
          setQuery((prev) => ({ ...prev, submission: prev.submission + 1 }));
        } else {
          setView((prev) => ({ ...prev, loadingMore: false, moreError: error }));
        }
      }
    );
  }, [token, entityType, action, shown, current, onLock]);

  const loading = !lock && !shown.error && shown.items === null;
  return { view: shown, filters, lock, loading, apply, refresh, loadMore };
}
