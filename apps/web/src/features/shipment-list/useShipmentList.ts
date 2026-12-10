'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ShipmentListItem } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  NO_FILTERS,
  ShipmentListError,
  fetchShipments,
  fetchWarehouseOptions,
  readShipmentFilters,
  shipmentFilterParams,
  type ShipmentFilters,
  type WarehouseOption,
} from './api';

export interface ShipmentListView {
  /** null until the first page of the current load arrives. */
  items: ShipmentListItem[] | null;
  nextCursor: string | null;
  /** Correlation ID of the latest successful read, for support. */
  correlationId: string | null;
  /** Failure that hides the list (first page): unavailable or a refused filter. */
  error: ShipmentListError | null;
  /** Failure while loading more: rows already shown stay visible. */
  moreError: ShipmentListError | null;
  loadingMore: boolean;
  /** Set when a refused cursor made the list restart at the first page. */
  restarted: boolean;
  /** The load (filters and submission count) this view belongs to. */
  load: string | null;
}

const EMPTY: ShipmentListView = {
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
  error instanceof ShipmentListError ? error : new ShipmentListError('unavailable');

/** Append rows in order, keeping the first copy of every shipment ID. */
export function mergeUnique(
  shown: ShipmentListItem[],
  incoming: ShipmentListItem[]
): ShipmentListItem[] {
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
 * Server state of the shop's shipment list (FEAT-SHP-08 B) and its applied filters, following the
 * audit-log cursor list: mount with `key` = the stored session token; every accepted submission is
 * a new first-page load; a 401 or 403 locks the screen as soon as its status line arrives while
 * its token is still the stored one; a refused cursor restarts from the first page.
 */
export function useShipmentList(token: string) {
  const [view, setView] = useState<ShipmentListView>(EMPTY);
  const [lock, setLock] = useState<ShipmentListError | null>(null);
  const [warehouses, setWarehouses] = useState<WarehouseOption[] | null>(null);
  // The screen mounts only in the browser (the stored token is null on the server), so the page
  // address is readable here: a filtered link opens already filtered.
  const [query, setQuery] = useState(() => ({
    filters:
      typeof window === 'undefined' ? NO_FILTERS : readShipmentFilters(window.location.search),
    submission: 0,
  }));
  const { filters, submission } = query;
  const generation = useRef(0);
  const more = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const filterKey = JSON.stringify(filters);
  const load = JSON.stringify([filterKey, submission]);
  const shown = useMemo<ShipmentListView>(
    () => (view.load === load ? view : { ...EMPTY, restarted: view.restarted }),
    [view, load]
  );

  const onLock = useCallback(
    (error: ShipmentListError) => {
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
    const abort = new AbortController();
    void fetchWarehouseOptions(token, abort.signal).then((options) => {
      if (!abort.signal.aborted) setWarehouses(options);
    });
    return () => abort.abort();
  }, [token]);

  useEffect(() => {
    generation.current += 1;
    more.current?.abort();
    if (locked.current) return;
    const version = generation.current;
    const abort = new AbortController();
    const applied = JSON.parse(filterKey) as ShipmentFilters;
    void fetchShipments(token, applied, null, onLock, abort.signal).then(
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
  }, [token, filterKey, submission, load, current, onLock]);

  useEffect(() => () => more.current?.abort(), []);

  // Back and Forward restore the filters recorded in the page address as a new first-page load.
  useEffect(() => {
    const restore = () => {
      if (locked.current) return;
      setView(EMPTY);
      setQuery((prev) => ({
        filters: readShipmentFilters(window.location.search),
        submission: prev.submission + 1,
      }));
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  /** Apply filters as a new submission: always a fresh first page, recorded in the address. */
  const apply = useCallback((next: ShipmentFilters) => {
    if (locked.current) return;
    const url = new URL(window.location.href);
    url.search = shipmentFilterParams(next, url.search).toString();
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
    setView(EMPTY);
    setQuery((prev) => ({ filters: next, submission: prev.submission + 1 }));
  }, []);

  /** Start again from the newest shipments (after a failure, or on request). */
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
    void fetchShipments(token, filters, cursor, onLock, abort.signal).then(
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
  }, [token, filters, shown, current, onLock]);

  const loading = !lock && !shown.error && shown.items === null;
  return { view: shown, filters, lock, loading, warehouses, apply, refresh, loadMore };
}
