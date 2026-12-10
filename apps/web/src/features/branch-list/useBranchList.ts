'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import {
  DEFAULT_QUERY,
  branchListPath,
  pageCount,
  readBranchPage,
  type BranchListQuery,
  type BranchPage,
} from './branch-list-query';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type BranchListView =
  | { kind: 'loading' }
  | { kind: 'ready'; page: BranchPage }
  | {
      kind: 'error';
      reason: 'session' | 'unavailable';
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
 * Server-driven branch list (FEAT-COM-02 B3). Every control change sends a new request and an
 * answer to an older request is dropped. A 403 on the current request locks the list as
 * forbidden until remount as soon as its status arrives; a superseded 403 is dropped. An emptied page
 * steps to the last page once per load; a second empty answer is an error (D12.3, D12.4).
 */
export function useBranchList() {
  const { token, isHydrating } = useAuth();
  const [query, setQueryState] = useState<BranchListQuery>(DEFAULT_QUERY);
  const [view, setView] = useState<BranchListView>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  const forbidden = useRef(false);
  const seq = useRef(0);
  const stepped = useRef(false);
  const saved = useRef(false);

  const setQuery = useCallback((next: Partial<BranchListQuery>) => {
    if (forbidden.current) return;
    stepped.current = false;
    saved.current = false;
    setView({ kind: 'loading' });
    setQueryState((current) => ({ ...current, page: 1, ...next }));
  }, []);

  /** `afterWrite` marks a refresh that follows a committed change; a retry keeps the mark. */
  const reload = useCallback((afterWrite = false) => {
    if (forbidden.current) return;
    stepped.current = false;
    if (afterWrite) saved.current = true;
    setView({ kind: 'loading' });
    setTick((value) => value + 1);
  }, []);

  useEffect(() => {
    if (isHydrating || forbidden.current) return;
    const mine = ++seq.current;
    const controller = new AbortController();
    const sent = query;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
    const current = () => !controller.signal.aborted && mine === seq.current && !forbidden.current;
    const fail = (reason: 'session' | 'unavailable', correlationId: string | null) =>
      setView({ kind: 'error', reason, correlationId, saved: saved.current });

    void (async () => {
      // Without a session the answer can only be 401; signing out does not ask again (D12.3).
      if (!token) {
        if (current()) fail('session', null);
        return;
      }
      let response: Response;
      try {
        response = await fetch(`${API_BASE}${branchListPath(sent)}`, {
          headers,
          signal: controller.signal,
        });
      } catch {
        if (current()) fail('unavailable', null);
        return;
      }
      if (response.status === 403) {
        // A superseded request's 403 must not lock the list the user is now looking at.
        if (controller.signal.aborted || mine !== seq.current || forbidden.current) return;
        // Lock on the status line of the current request, before its body arrives.
        forbidden.current = true;
        const wrote = saved.current;
        setView({ kind: 'forbidden', correlationId: correlationOf(null, response), saved: wrote });
        const denied = await response.json().catch(() => null);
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
        fail('session', correlationId);
        return;
      }
      const page = response.ok ? readBranchPage(body, sent) : null;
      if (!page) {
        fail('unavailable', correlationId);
        return;
      }
      // A page emptied by a change elsewhere moves to the new last page (page 1 when nothing is
      // left) instead of showing empty, once per load: still empty after the step is an error.
      if (page.rows.length === 0 && sent.page > 1) {
        if (stepped.current) {
          stepped.current = false;
          fail('unavailable', correlationId);
          return;
        }
        stepped.current = true;
        setQueryState({ ...sent, page: pageCount(page.total, sent.limit) });
        return;
      }
      stepped.current = false;
      saved.current = false;
      setView({ kind: 'ready', page });
    })();

    return () => controller.abort();
  }, [isHydrating, token, query, tick]);

  return { query, view, setQuery, reload };
}
