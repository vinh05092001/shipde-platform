'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import {
  DEFAULT_QUERY,
  pageCount,
  readWarehousePage,
  warehouseListPath,
  type WarehouseListQuery,
  type WarehousePage,
} from './list-query';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type WarehouseListView =
  | { kind: 'loading' }
  | { kind: 'ready'; page: WarehousePage }
  | { kind: 'error'; reason: 'session' | 'unavailable'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null };

function correlationOf(body: unknown, response: Response): string | null {
  const meta = (body as { meta?: { correlation_id?: unknown } } | null)?.meta;
  const id = typeof meta?.correlation_id === 'string' ? meta.correlation_id : null;
  const candidate = id ?? response.headers.get('x-correlation-id');
  return candidate && SAFE_ID.test(candidate) ? candidate : null;
}

/**
 * Server-driven warehouse list (FEAT-COM-02 B1). Every control change sends a new request; an
 * answer to an older request is dropped, and a 403 locks the list as forbidden until remount,
 * even when it answers an older request.
 */
export function useWarehouseList() {
  const { token, isHydrating } = useAuth();
  const [query, setQueryState] = useState<WarehouseListQuery>(DEFAULT_QUERY);
  const [view, setView] = useState<WarehouseListView>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  const forbidden = useRef(false);
  const seq = useRef(0);

  const setQuery = useCallback((next: Partial<WarehouseListQuery>) => {
    if (forbidden.current) return;
    setView({ kind: 'loading' });
    setQueryState((current) => ({ ...current, page: 1, ...next }));
  }, []);

  const reload = useCallback(() => {
    if (forbidden.current) return;
    setView({ kind: 'loading' });
    setTick((value) => value + 1);
  }, []);

  useEffect(() => {
    if (isHydrating || forbidden.current) return;
    const mine = ++seq.current;
    const controller = new AbortController();
    const sent = query;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    void (async () => {
      let response: Response;
      let body: unknown = null;
      try {
        response = await fetch(`${API_BASE}${warehouseListPath(sent)}`, {
          headers,
          signal: controller.signal,
        });
        body = await response.json().catch(() => null);
      } catch {
        if (controller.signal.aborted || mine !== seq.current || forbidden.current) return;
        setView({ kind: 'error', reason: 'unavailable', correlationId: null });
        return;
      }
      const correlationId = correlationOf(body, response);
      if (response.status === 403) {
        forbidden.current = true;
        setView({ kind: 'forbidden', correlationId });
        return;
      }
      if (mine !== seq.current || forbidden.current) return;
      if (response.status === 401) {
        setView({ kind: 'error', reason: 'session', correlationId });
        return;
      }
      const page = response.ok ? readWarehousePage(body, sent) : null;
      if (!page) {
        setView({ kind: 'error', reason: 'unavailable', correlationId });
        return;
      }
      // A page emptied by a change elsewhere moves to the new last page instead of showing empty.
      if (page.rows.length === 0 && sent.page > 1 && page.total > 0) {
        setQueryState({ ...sent, page: pageCount(page.total, sent.limit) });
        return;
      }
      setView({ kind: 'ready', page });
    })();

    return () => controller.abort();
  }, [isHydrating, token, query, tick]);

  return { query, view, setQuery, reload };
}
