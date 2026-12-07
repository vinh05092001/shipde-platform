'use client';

import type { PickupRequest } from '@shipde/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isCurrentToken } from '../pickup-handover/usePickupHandover';
import { listRequests, PickupListError, type PickupStatus } from './pickup-list-api';

export type ListView =
  | { phase: 'loading' }
  | { phase: 'failed'; error: PickupListError }
  | {
      phase: 'ready';
      items: PickupRequest[];
      nextCursor: string | null;
      correlationId: string;
      more: 'idle' | 'loading' | PickupListError;
    };

export const asListError = (caught: unknown) =>
  caught instanceof PickupListError ? caught : new PickupListError('unavailable', null);

/** The call context: a 401 signs out only the session that got it (D15). */
export const callFor = (token: string, onSignedOut: () => void, signal: AbortSignal) => ({
  token,
  signal,
  onExpired: () => {
    if (isCurrentToken(token)) onSignedOut();
  },
});

/**
 * D13: one date's requests, page by page. Mount with `key` = token + query, so a new filter starts
 * from a fresh first page; state only changes when an answer arrives.
 */
export function usePickupList(
  date: string,
  status: PickupStatus | null,
  warehouseId: string | null,
  token: string,
  onSignedOut: () => void
) {
  const query = useMemo(() => ({ date, status, warehouseId }), [date, status, warehouseId]);
  const [view, setView] = useState<ListView>({ phase: 'loading' });
  const inFlight = useRef<AbortController | null>(null);

  const fetchPage = useCallback(
    (cursor: string | null, prior: PickupRequest[]) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      listRequests(callFor(token, onSignedOut, controller.signal), query, cursor).then(
        (page) => {
          if (controller.signal.aborted) return;
          const seen = new Set(prior.map((i) => i.id.toLowerCase()));
          const fresh = page.items.filter((i) => !seen.has(i.id.toLowerCase()));
          setView({ phase: 'ready', ...page, items: [...prior, ...fresh], more: 'idle' });
        },
        (caught: unknown) => {
          if (controller.signal.aborted) return;
          const error = asListError(caught);
          setView((prev) =>
            prev.phase === 'ready' && cursor ? { ...prev, more: error } : { phase: 'failed', error }
          );
        }
      );
    },
    [query, token, onSignedOut]
  );

  useEffect(() => {
    fetchPage(null, []);
    return () => inFlight.current?.abort();
  }, [fetchPage]);

  const reload = useCallback(() => {
    setView({ phase: 'loading' });
    fetchPage(null, []);
  }, [fetchPage]);

  const loadMore = useCallback(() => {
    if (view.phase !== 'ready' || !view.nextCursor || view.more === 'loading') return;
    setView({ ...view, more: 'loading' });
    fetchPage(view.nextCursor, view.items);
  }, [view, fetchPage]);

  /** D14: a decoded CANCELLED answer replaces its row; nothing else does. */
  const replace = useCallback(
    (item: PickupRequest) =>
      setView((prev) =>
        prev.phase === 'ready'
          ? {
              ...prev,
              items: prev.items.map((i) =>
                i.id.toLowerCase() === item.id.toLowerCase() ? item : i
              ),
            }
          : prev
      ),
    []
  );
  return { view, reload, loadMore, replace };
}
