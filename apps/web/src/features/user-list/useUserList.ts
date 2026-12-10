'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import {
  DEFAULT_QUERY,
  MAX_PAGE,
  pageCount,
  readUserPage,
  userListPath,
  type UserListQuery,
  type UserPage,
} from './user-list-query';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type UserListView =
  | { kind: 'loading' }
  | { kind: 'ready'; page: UserPage }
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

export interface UseUserListOptions {
  /** False in static fixture mode, inactive subtabs, or when role-gated. */
  enabled: boolean;
  /** Runs when page, limit, sort or filters change (or clamp), so bulk selections clear. */
  onQueryChange?: () => void;
  /** Runs on the status line of a current 403, so open edit/mutation modals close immediately. */
  onForbidden?: () => void;
}

/**
 * Server-driven users list (FEAT-COM-02 B4). Every control change sends an explicit paged request;
 * older or aborted answers (including superseded 403s) are dropped. A 403 on the current request
 * locks the list as forbidden on the status line before reading its body. An emptied later page
 * clamps to the new last page (or page 1 when total is 0) at most once per load.
 */
export function useUserList(options: UseUserListOptions) {
  const { enabled, onQueryChange, onForbidden } = options;
  const { token, isHydrating, logout } = useAuth();
  const [query, setQueryState] = useState<UserListQuery>(DEFAULT_QUERY);
  const [view, setView] = useState<UserListView>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  const forbidden = useRef(false);
  const seq = useRef(0);
  const stepped = useRef(false);
  const saved = useRef(false);

  // Keep latest callbacks in refs so the fetch effect depends only on query/session inputs.
  const signOut = useRef(logout);
  const onQueryChangeRef = useRef(onQueryChange);
  const onForbiddenRef = useRef(onForbidden);
  useEffect(() => {
    signOut.current = logout;
    onQueryChangeRef.current = onQueryChange;
    onForbiddenRef.current = onForbidden;
  });

  const setQuery = useCallback((next: Partial<UserListQuery>) => {
    if (forbidden.current) return;
    stepped.current = false;
    saved.current = false;
    onQueryChangeRef.current?.();
    setView({ kind: 'loading' });
    setQueryState((current) => {
      const targetPage =
        next.page !== undefined ? Math.min(MAX_PAGE, Math.max(1, Math.trunc(next.page))) : 1;
      return { ...current, ...next, page: targetPage };
    });
  }, []);

  /** Reloads the current page and filters; `afterWrite` keeps the saved notice if reload fails. */
  const reload = useCallback((afterWrite = false) => {
    if (forbidden.current) return;
    stepped.current = false;
    if (afterWrite) saved.current = true;
    setView({ kind: 'loading' });
    setTick((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!enabled || isHydrating || forbidden.current) return;
    const mine = ++seq.current;
    const controller = new AbortController();
    const sent = query;
    const current = () => !controller.signal.aborted && mine === seq.current && !forbidden.current;
    const fail = (reason: 'session' | 'switched' | 'unavailable', correlationId: string | null) =>
      setView({ kind: 'error', reason, correlationId, saved: saved.current });

    void (async () => {
      if (!token) {
        if (current()) fail('session', null);
        return;
      }
      let response: Response;
      try {
        response = await fetch(`${API_BASE}${userListPath(sent)}`, {
          headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal: controller.signal,
        });
      } catch {
        if (current()) fail('unavailable', null);
        return;
      }
      if (response.status === 401) {
        const stale = localStorage.getItem('shipde_session_ref') !== token;
        if (current()) fail(stale ? 'switched' : 'session', correlationOf(null, response));
        if (!stale) signOut.current();
        return;
      }
      if (!current()) return;
      if (response.status === 403) {
        forbidden.current = true;
        const wrote = saved.current;
        onForbiddenRef.current?.();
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
      const page = response.ok ? readUserPage(body, sent) : null;
      if (!page) {
        fail('unavailable', correlationId);
        return;
      }
      if (page.rows.length === 0 && sent.page > 1) {
        if (stepped.current) {
          stepped.current = false;
          fail('unavailable', correlationId);
          return;
        }
        stepped.current = true;
        onQueryChangeRef.current?.();
        setQueryState({ ...sent, page: pageCount(page.total, sent.limit) });
        return;
      }
      stepped.current = false;
      saved.current = false;
      setView({ kind: 'ready', page });
    })();

    return () => controller.abort();
  }, [enabled, isHydrating, token, query, tick]);

  return { query, view, setQuery, reload };
}
