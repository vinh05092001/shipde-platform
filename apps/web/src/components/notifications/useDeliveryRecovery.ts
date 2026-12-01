'use client';

import { useEffect, useRef, useState } from 'react';
import type { NotificationDeliveryRecoveryItemDto } from '@shipde/contracts';
import {
  NotificationApiError,
  fetchRecipientProfile,
  fetchRecoverableDeliveries,
  redeliverNotification,
  type RecoveryState,
} from './notifications-api';
import { isUncertainAfter, type RedeliverCommand } from './redeliver-command';
import { isDenied, nullUnlessDenied, toApiError } from './useNotificationCenter';

interface Loaded {
  state: RecoveryState;
  reload: number;
  items: NotificationDeliveryRecoveryItemDto[];
  nextCursor: string | null;
  timezone: string | null;
  error: NotificationApiError | null;
}

export interface TrackedCommand {
  command: RedeliverCommand;
  sending: boolean;
  /** The command may already have been committed. */
  uncertain: boolean;
  error: NotificationApiError | null;
}

export type Outcome =
  | { kind: 'committed'; command: RedeliverCommand; attempts: number }
  | { kind: 'rejected'; command: RedeliverCommand; error: NotificationApiError };

/** Mount with `key={token}`, as for the notification center. */
export function useDeliveryRecovery(token: string) {
  const [state, setState] = useState<RecoveryState>('');
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [tracked, setTracked] = useState<Record<string, TrackedCommand>>({});
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [denied, setDenied] = useState<NotificationApiError | null>(null);
  const [moreError, setMoreError] = useState<NotificationApiError | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const mounted = useRef(true);
  const listVersion = useRef(0);
  /** Blocks a second send in the same tick, before React has rendered the first one. */
  const inFlight = useRef(new Set<string>());

  /** Only a list requested after the refusal may show deliveries again. */
  const deny = (error: NotificationApiError) => {
    listVersion.current += 1;
    setDenied(error);
  };

  useEffect(() => {
    mounted.current = true;
    const onOnline = () => setReload((value) => value + 1);
    window.addEventListener('online', onOnline);
    return () => {
      mounted.current = false;
      window.removeEventListener('online', onOnline);
    };
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    const version = ++listVersion.current;
    const load = async () => {
      const base = { state, reload, items: [], nextCursor: null, timezone: null };
      try {
        const [page, profile] = await Promise.all([
          fetchRecoverableDeliveries(token, state, null, abort.signal),
          fetchRecipientProfile(token, abort.signal).catch(nullUnlessDenied),
        ]);
        if (abort.signal.aborted || version !== listVersion.current) return;
        setDenied(null);
        setMoreError(null);
        setLoaded({
          ...base,
          items: page.items,
          nextCursor: page.next_cursor,
          timezone: profile?.timezone ?? null,
          error: null,
        });
      } catch (caught) {
        if (abort.signal.aborted || version !== listVersion.current) return;
        const error = toApiError(caught);
        if (isDenied(error)) setDenied(error);
        setLoaded({ ...base, error });
      }
    };
    void load();
    return () => abort.abort();
  }, [token, state, reload]);

  const refresh = () => setReload((value) => value + 1);

  const send = async (command: RedeliverCommand) => {
    const id = command.item.id;
    const previous = tracked[id];
    // An uncertain command must be settled before this delivery can get a different one.
    if (inFlight.current.has(id) || (previous && previous.command !== command)) return;
    const wasUncertain = previous?.uncertain ?? false;
    inFlight.current.add(id);
    setOutcome(null);
    setTracked((prev) => ({
      ...prev,
      [id]: { command, sending: true, uncertain: wasUncertain, error: null },
    }));
    const settle = () =>
      setTracked((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([deliveryId]) => deliveryId !== id))
      );
    try {
      const committed = await redeliverNotification(token, id, command.body);
      if (!mounted.current) return;
      settle();
      setOutcome({ kind: 'committed', command, attempts: committed.attempts });
      refresh();
    } catch (caught) {
      if (!mounted.current) return;
      const error = toApiError(caught);
      if (isUncertainAfter(error, wasUncertain)) {
        setTracked((prev) => ({
          ...prev,
          [id]: { command, sending: false, uncertain: true, error },
        }));
      } else {
        settle();
        setOutcome({ kind: 'rejected', command, error });
      }
      if (isDenied(error)) deny(error);
      // Show the current rows. The command is never sent again without the operator.
      else if (error.kind !== 'unavailable') refresh();
    } finally {
      inFlight.current.delete(id);
    }
  };

  const loadMore = async () => {
    if (!loaded?.nextCursor || loadingMore) return;
    const version = listVersion.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await fetchRecoverableDeliveries(token, loaded.state, loaded.nextCursor);
      if (!mounted.current || version !== listVersion.current) return;
      setLoaded((prev) => {
        if (!prev) return prev;
        const known = new Set(prev.items.map((item) => item.id));
        return {
          ...prev,
          items: [...prev.items, ...page.items.filter((item) => !known.has(item.id))],
          nextCursor: page.next_cursor,
        };
      });
    } catch (caught) {
      if (!mounted.current || version !== listVersion.current) return;
      const error = toApiError(caught);
      if (isDenied(error)) deny(error);
      else setMoreError(error);
    } finally {
      if (mounted.current) setLoadingMore(false);
    }
  };

  return {
    state,
    setState,
    current: loaded && loaded.state === state ? loaded : null,
    refreshing: loaded?.state !== state || loaded?.reload !== reload,
    tracked,
    outcome,
    denied,
    moreError,
    loadingMore,
    refresh,
    send,
    loadMore,
  };
}
