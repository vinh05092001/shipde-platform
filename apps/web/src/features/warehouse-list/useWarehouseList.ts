'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import {
  DEFAULT_QUERY,
  pageCount,
  readWarehousePage,
  readWarehouseQuery,
  warehouseListPath,
  warehouseQueryParams,
  type WarehouseListQuery,
  type WarehousePage,
} from './list-query';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type WarehouseListView =
  | { kind: 'loading' }
  | { kind: 'ready'; page: WarehousePage }
  | {
      kind: 'error';
      /** `switched`: a 401 for a session another tab has since replaced; nothing is signed out. */
      reason: 'session' | 'switched' | 'unavailable';
      correlationId: string | null;
      /** A change was committed and only the list refresh after it failed. */
      saved: boolean;
    }
  | { kind: 'forbidden'; correlationId: string | null; saved: boolean };

const safeId = (value: unknown): string | null =>
  typeof value === 'string' && SAFE_ID.test(value) ? value : null;

function correlationOf(body: unknown, response: Response): string | null {
  const meta = (body as { meta?: { correlation_id?: unknown } } | null)?.meta;
  return safeId(meta?.correlation_id) ?? safeId(response.headers.get('x-correlation-id'));
}

/**
 * Server-driven warehouse list (FEAT-COM-02 B1). Every control change sends a new request, and an
 * answer to an older or aborted request is dropped, a 403 included. A 403 to the current request
 * locks the list as forbidden until remount as soon as its status line arrives, before the body.
 * A page past the end (rows emptied elsewhere) moves to the new last page, page 1 when none are
 * left; the reader only accepts an empty page whose total puts nothing on it, so this ends.
 */
export function useWarehouseList() {
  const { token, isHydrating, logout } = useAuth();
  // Outside the Next router (the interaction harness) there are no search params; read the address.
  const searchParams = useSearchParams();
  const [query, setQueryState] = useState<WarehouseListQuery>(() =>
    readWarehouseQuery(
      searchParams
        ? searchParams.toString()
        : typeof window === 'undefined'
          ? ''
          : window.location.search
    )
  );
  // The latest chosen view, updated in handlers only, so a quick second change merges onto it.
  const latest = useRef(query);
  const [view, setView] = useState<WarehouseListView>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  const forbidden = useRef(false);
  const seq = useRef(0);
  const saved = useRef(false);
  // AuthContext builds `logout` anew each render, so the request effect reads it through a ref.
  const signOut = useRef(logout);
  useEffect(() => {
    signOut.current = logout;
  });

  const setQuery = useCallback((next: Partial<WarehouseListQuery>) => {
    if (forbidden.current) return;
    const merged: WarehouseListQuery = { ...latest.current, page: 1, ...next };
    saved.current = false;
    setView({ kind: 'loading' });
    latest.current = merged;
    setQueryState(merged);
    // Each view the user picks becomes a history entry, so Back and Forward step through them.
    const url = new URL(window.location.href);
    url.search = warehouseQueryParams(merged, url.search).toString();
    if (url.href !== window.location.href) window.history.pushState(null, '', url);
  }, []);

  useEffect(() => {
    const restore = () => {
      if (forbidden.current) return;
      const next = readWarehouseQuery(window.location.search);
      saved.current = false;
      setView({ kind: 'loading' });
      latest.current = next;
      setQueryState(next);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  /** `afterWrite` marks a refresh that follows a committed change; a retry keeps the mark. */
  const reload = useCallback((afterWrite = false) => {
    if (forbidden.current) return;
    if (afterWrite) saved.current = true;
    setView({ kind: 'loading' });
    setTick((value) => value + 1);
  }, []);

  useEffect(() => {
    if (isHydrating || forbidden.current) return;
    const mine = ++seq.current;
    const controller = new AbortController();
    const sent = query;
    const current = () => !controller.signal.aborted && mine === seq.current && !forbidden.current;
    const fail = (reason: 'session' | 'switched' | 'unavailable', correlationId: string | null) =>
      setView({ kind: 'error', reason, correlationId, saved: saved.current });

    void (async () => {
      // Without a session the answer can only be 401, so it is not asked for.
      if (!token) {
        if (current()) fail('session', null);
        return;
      }
      let response: Response;
      try {
        response = await fetch(`${API_BASE}${warehouseListPath(sent)}`, {
          headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
      } catch {
        if (current()) fail('unavailable', null);
        return;
      }
      if (response.status === 401) {
        // D17.3: decided on the status line, before any body read and even if this request was
        // aborted or superseded. Only the session that got the 401 is signed out: if another tab
        // has since stored a newer login, that login is kept and this tab is told to reload.
        const stale = localStorage.getItem('shipde_session_ref') !== token;
        if (current()) fail(stale ? 'switched' : 'session', correlationOf(null, response));
        if (!stale) signOut.current();
        return;
      }
      if (!current()) return;
      if (response.status === 403) {
        // Lock on the status line; the body only adds its correlation id.
        forbidden.current = true;
        const wrote = saved.current;
        setView({ kind: 'forbidden', correlationId: correlationOf(null, response), saved: wrote });
        const denied: unknown = await response.json().catch(() => null);
        if (mine !== seq.current) return;
        setView({
          kind: 'forbidden',
          correlationId: correlationOf(denied, response),
          saved: wrote,
        });
        return;
      }
      const body: unknown = await response.json().catch(() => null);
      if (!current()) return;
      const correlationId = correlationOf(body, response);
      const page = response.ok ? readWarehousePage(body, sent) : null;
      if (!page) {
        fail('unavailable', correlationId);
        return;
      }
      if (page.rows.length === 0 && sent.page > 1) {
        const last = { ...sent, page: pageCount(page.total, sent.limit) };
        latest.current = last;
        setQueryState(last);
        // The page in the address no longer exists, so the entry is corrected in place.
        const url = new URL(window.location.href);
        url.search = warehouseQueryParams(last, url.search).toString();
        window.history.replaceState(window.history.state, '', url);
        return;
      }
      saved.current = false;
      setView({ kind: 'ready', page });
    })();

    return () => controller.abort();
  }, [isHydrating, token, query, tick]);

  return { query, view, setQuery, reload };
}
