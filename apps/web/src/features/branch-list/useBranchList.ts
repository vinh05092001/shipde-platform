'use client';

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
  | { kind: 'error'; reason: 'session' | 'unavailable'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null };

const safeId = (value: unknown): string | null =>
  typeof value === 'string' && SAFE_ID.test(value) ? value : null;

function correlationOf(body: unknown, response: Response): string | null {
  const meta = (body as { meta?: { correlation_id?: unknown } } | null)?.meta;
  return safeId(meta?.correlation_id) ?? safeId(response.headers.get('x-correlation-id'));
}

/**
 * Server-driven branch list (FEAT-COM-02 B3). Every control change sends a new request and an
 * answer to an older request is dropped. A 403 locks the list as forbidden until remount as soon
 * as its status arrives, even when it answers an older or since-aborted request.
 */
export function useBranchList() {
  const { token, isHydrating } = useAuth();
  const [query, setQueryState] = useState<BranchListQuery>(DEFAULT_QUERY);
  const [view, setView] = useState<BranchListView>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  const forbidden = useRef(false);
  const seq = useRef(0);

  const setQuery = useCallback((next: Partial<BranchListQuery>) => {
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
    const current = () => !controller.signal.aborted && mine === seq.current && !forbidden.current;

    void (async () => {
      let response: Response;
      try {
        response = await fetch(`${API_BASE}${branchListPath(sent)}`, {
          headers,
          signal: controller.signal,
        });
      } catch {
        if (current()) setView({ kind: 'error', reason: 'unavailable', correlationId: null });
        return;
      }
      if (response.status === 403) {
        // Lock on the status line, before the body and whether or not this answer is current.
        forbidden.current = true;
        setView({ kind: 'forbidden', correlationId: correlationOf(null, response) });
        const denied = await response.json().catch(() => null);
        setView({ kind: 'forbidden', correlationId: correlationOf(denied, response) });
        return;
      }
      const body: unknown = await response.json().catch(() => null);
      if (!current()) return;
      const correlationId = correlationOf(body, response);
      if (response.status === 401) {
        setView({ kind: 'error', reason: 'session', correlationId });
        return;
      }
      const page = response.ok ? readBranchPage(body, sent) : null;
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
