'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { BranchActivityItem } from '@shipde/contracts';
import { BranchActivityError, fetchBranchActivity, storedSessionToken } from './api';

export interface ActivityView {
  /** null until the first page of the current load arrives, and after access is lost. */
  items: BranchActivityItem[] | null;
  nextCursor: string | null;
  /** Correlation ID of the latest successful read, for support. */
  correlationId: string | null;
  /** Failure that hides the whole history (first page, or access lost while paging). */
  error: BranchActivityError | null;
  /** Failure while loading more: entries already shown stay visible. */
  moreError: BranchActivityError | null;
  loadingMore: boolean;
  /** Set when an invalid continuation made the history restart at the first page. */
  restarted: boolean;
}

const EMPTY: ActivityView = {
  items: null,
  nextCursor: null,
  correlationId: null,
  error: null,
  moreError: null,
  loadingMore: false,
  restarted: false,
};

/** No session is stored (signed out here or in another tab): ask to sign in, send nothing. */
const SIGNED_OUT: ActivityView = { ...EMPTY, error: new BranchActivityError('session') };

const toError = (error: unknown) =>
  error instanceof BranchActivityError ? error : new BranchActivityError('unavailable');

function subscribeToStorage(onChange: () => void) {
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
}

/**
 * The session token stored for this origin, re-read on every render and whenever another tab
 * changes storage. Key the history on it so a sign-in elsewhere drops the previous tenant's rows.
 */
export function useStoredSessionToken(): string | null {
  return useSyncExternalStore(subscribeToStorage, storedSessionToken, () => null);
}

/** Append entries in order, keeping the first copy of every event ID (also within one page). */
export function mergeUnique(shown: BranchActivityItem[], incoming: BranchActivityItem[]) {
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
 * Server state for one branch's history. Mount with `key` = session token + branch ID, so another
 * session, tenant or branch starts empty and answers for the previous context are dropped.
 * `token` is the stored session exactly as `useStoredSessionToken` returns it (null when signed out).
 */
export function useBranchActivity(token: string | null, branchId: string) {
  const [view, setView] = useState<ActivityView>(EMPTY);
  const [reload, setReload] = useState(0);
  /** Bumped by every first-page load; a load-more answer from an older load is ignored. */
  const generation = useRef(0);
  const more = useRef<AbortController | null>(null);
  /** An answer is used only while this panel's session is still the stored one. */
  const current = useCallback(
    (signal: AbortSignal, version = generation.current) =>
      !signal.aborted && version === generation.current && storedSessionToken() === token,
    [token]
  );
  /** Access lost: clear history now, then add the error body's correlation ID if it arrives. */
  const deny = useCallback((error: BranchActivityError) => {
    setView({ ...EMPTY, error });
    void error.details?.then((detailed) =>
      setView((prev) => (prev.error === error ? { ...prev, error: detailed } : prev))
    );
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    generation.current += 1;
    more.current?.abort();
    if (token === null) return;
    const version = generation.current;
    void fetchBranchActivity(token, branchId, null, abort.signal).then(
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
        const error = toError(caught);
        if (error.details) deny(error);
        // The restart notice only stands next to a restarted page that actually arrived.
        else setView({ ...EMPTY, error });
      }
    );
    return () => abort.abort();
  }, [token, branchId, reload, current, deny]);

  useEffect(() => () => more.current?.abort(), []);

  const retry = useCallback(() => {
    setView(EMPTY);
    setReload((value) => value + 1);
  }, []);

  const loadMore = useCallback(() => {
    const cursor = view.nextCursor;
    if (token === null || !cursor || view.loadingMore || !view.items) return;
    const version = generation.current;
    const abort = new AbortController();
    more.current = abort;
    setView((prev) => ({ ...prev, loadingMore: true, moreError: null }));
    void fetchBranchActivity(token, branchId, cursor, abort.signal).then(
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
          // The continuation is no longer accepted: start again from the newest entries.
          setView({ ...EMPTY, restarted: true });
          setReload((value) => value + 1);
        } else if (error.kind === 'unavailable') {
          setView((prev) => ({ ...prev, loadingMore: false, moreError: error }));
        } else {
          // Session, permission or branch lost: entries shown so far must not stay visible.
          deny(error);
        }
      }
    );
  }, [token, branchId, view.nextCursor, view.loadingMore, view.items, current, deny]);

  return { view: token === null ? SIGNED_OUT : view, retry, loadMore };
}
