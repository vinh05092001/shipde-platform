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
  | {
      kind: 'error';
      reason: 'session' | 'unavailable';
      correlationId: string | null;
      /** A change was committed and only the list refresh after it failed. */
      saved: boolean;
    }
  | { kind: 'forbidden'; correlationId: string | null; saved: boolean };

/**
 * A 401 signs out at once, and signing out remounts this screen outside the shell; what the lost
 * session showed (its reference and whether a change had been saved) survives that here, in memory
 * only, until a session exists again.
 */
let signedOut: { correlationId: string | null; saved: boolean } | null = null;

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
  const [query, setQueryState] = useState<WarehouseListQuery>(DEFAULT_QUERY);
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
    saved.current = false;
    setView({ kind: 'loading' });
    setQueryState((current) => ({ ...current, page: 1, ...next }));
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
    const fail = (reason: 'session' | 'unavailable', correlationId: string | null) =>
      setView({ kind: 'error', reason, correlationId, saved: saved.current });

    void (async () => {
      // Without a session the answer can only be 401, so it is not asked for.
      if (!token) {
        if (current())
          setView({
            kind: 'error',
            reason: 'session',
            correlationId: signedOut?.correlationId ?? null,
            saved: signedOut?.saved ?? saved.current,
          });
        return;
      }
      signedOut = null;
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
      if (response.status === 401) {
        // D9.3: an expired session is signed out now, not only when the link is followed.
        signedOut = { correlationId, saved: saved.current };
        fail('session', correlationId);
        signOut.current();
        return;
      }
      const page = response.ok ? readWarehousePage(body, sent) : null;
      if (!page) {
        fail('unavailable', correlationId);
        return;
      }
      if (page.rows.length === 0 && sent.page > 1) {
        setQueryState({ ...sent, page: pageCount(page.total, sent.limit) });
        return;
      }
      saved.current = false;
      setView({ kind: 'ready', page });
    })();

    return () => controller.abort();
  }, [isHydrating, token, query, tick]);

  return { query, view, setQuery, reload };
}
