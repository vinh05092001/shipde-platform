'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { BranchActivityItem } from '@shipde/contracts';
import { BranchActivityError, fetchBranchActivity } from './api';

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

const toError = (error: unknown) =>
  error instanceof BranchActivityError ? error : new BranchActivityError('unavailable');

/**
 * Server state for one branch's history. Mount with `key` = session token + branch ID, so another
 * session, tenant or branch starts empty and answers for the previous context are dropped.
 */
export function useBranchActivity(token: string, branchId: string) {
  const [view, setView] = useState<ActivityView>(EMPTY);
  const [reload, setReload] = useState(0);
  /** Bumped by every first-page load; a load-more answer from an older load is ignored. */
  const generation = useRef(0);
  const more = useRef<AbortController | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    generation.current += 1;
    more.current?.abort();
    void fetchBranchActivity(token, branchId, null, abort.signal).then(
      (page) => {
        if (abort.signal.aborted) return;
        setView((prev) => ({
          ...EMPTY,
          restarted: prev.restarted,
          items: page.items,
          nextCursor: page.nextCursor,
          correlationId: page.correlationId,
        }));
      },
      (error: unknown) => {
        if (abort.signal.aborted) return;
        setView((prev) => ({ ...EMPTY, restarted: prev.restarted, error: toError(error) }));
      }
    );
    return () => abort.abort();
  }, [token, branchId, reload]);

  useEffect(() => () => more.current?.abort(), []);

  const retry = useCallback(() => {
    setView(EMPTY);
    setReload((value) => value + 1);
  }, []);

  const loadMore = useCallback(() => {
    const cursor = view.nextCursor;
    if (!cursor || view.loadingMore || !view.items) return;
    const version = generation.current;
    const abort = new AbortController();
    more.current = abort;
    setView((prev) => ({ ...prev, loadingMore: true, moreError: null }));
    void fetchBranchActivity(token, branchId, cursor, abort.signal).then(
      (page) => {
        if (abort.signal.aborted || version !== generation.current) return;
        setView((prev) => {
          const known = new Set((prev.items ?? []).map((item) => item.id));
          return {
            ...prev,
            items: [...(prev.items ?? []), ...page.items.filter((item) => !known.has(item.id))],
            nextCursor: page.nextCursor,
            correlationId: page.correlationId,
            loadingMore: false,
            restarted: false,
          };
        });
      },
      (caught: unknown) => {
        if (abort.signal.aborted || version !== generation.current) return;
        const error = toError(caught);
        if (error.kind === 'invalid_page') {
          // The continuation is no longer accepted: start again from the newest entries.
          setView({ ...EMPTY, restarted: true });
          setReload((value) => value + 1);
        } else if (error.kind === 'unavailable') {
          setView((prev) => ({ ...prev, loadingMore: false, moreError: error }));
        } else {
          // Session, permission or branch lost: entries shown so far must not stay visible.
          setView({ ...EMPTY, error });
        }
      }
    );
  }, [token, branchId, view.nextCursor, view.loadingMore, view.items]);

  return { view, retry, loadMore };
}
