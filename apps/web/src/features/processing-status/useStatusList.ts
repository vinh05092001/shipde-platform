'use client';

import type { StatementWaybillProcessingStatus } from '@shipde/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type Continuation,
  type ImportStatus,
  type ProcessingStatus,
  readStatusPage,
  StatusError,
} from './api';

export type StatusView =
  | { phase: 'loading' }
  | { phase: 'failed'; error: StatusError }
  | {
      phase: 'ready';
      importStatus: ImportStatus;
      carrierAccountId: string;
      items: StatementWaybillProcessingStatus[];
      nextCursor: string | null;
      correlationId: string;
      more: 'idle' | 'loading' | StatusError;
    };

type Ready = Extract<StatusView, { phase: 'ready' }>;

const asStatusError = (caught: unknown) =>
  caught instanceof StatusError ? caught : new StatusError('unknown', null);

/** What the next page must continue (D13). */
export const continuationOf = (view: Ready): Continuation => ({
  importStatus: view.importStatus,
  carrierAccountId: view.carrierAccountId,
  afterRow: view.items.at(-1)?.first_row_number ?? 0,
  waybills: new Set(view.items.map((i) => i.normalized_waybill)),
});

/**
 * D14: one statement's statuses, page by page. Mount with `key` = token, so no page of one session
 * is shown in another; the request starts in the effect and state only changes when it answers.
 */
export function useStatusList(
  importId: string,
  token: string,
  onStatus: (s: number) => void,
  status: ProcessingStatus | null
) {
  const [view, setView] = useState<StatusView>({ phase: 'loading' });
  const inFlight = useRef<AbortController | null>(null);

  const fetchPage = useCallback(
    (prior: Ready | null) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      const cursor = prior?.nextCursor ?? null;
      const after = prior ? continuationOf(prior) : null;
      readStatusPage(token, importId, cursor, after, onStatus, controller.signal, status).then(
        ({ page, correlationId }) => {
          if (controller.signal.aborted) return;
          setView({
            phase: 'ready',
            importStatus: page.import_status,
            carrierAccountId: page.carrier_account_id,
            items: [...(prior?.items ?? []), ...page.items],
            nextCursor: page.next_cursor,
            correlationId,
            more: 'idle',
          });
        },
        (caught: unknown) => {
          if (controller.signal.aborted) return;
          const error = asStatusError(caught);
          // D14: a failed next page keeps the loaded rows and offers the same cursor again.
          setView(prior ? { ...prior, more: error } : { phase: 'failed', error });
        }
      );
    },
    [importId, token, onStatus, status]
  );

  useEffect(() => {
    fetchPage(null);
    return () => inFlight.current?.abort();
  }, [fetchPage]);

  const reload = useCallback(() => {
    setView({ phase: 'loading' });
    fetchPage(null);
  }, [fetchPage]);

  const loadMore = useCallback(() => {
    if (view.phase !== 'ready' || !view.nextCursor || view.more === 'loading') return;
    setView({ ...view, more: 'loading' });
    fetchPage(view);
  }, [view, fetchPage]);

  return { view, reload, loadMore };
}
