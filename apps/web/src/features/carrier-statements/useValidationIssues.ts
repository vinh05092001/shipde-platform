'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import { ownerChangeIn, screenOwner } from '../claim-policies/session-request';
import {
  loadValidationIssues,
  VALIDATION_ISSUES_PAGE_LIMIT,
  type ValidationIssuesOutcome,
} from './validation-issues-api';
import {
  EMPTY_ISSUE_FILTER,
  type ValidationIssueCode,
  type ValidationIssueField,
  type ValidationIssueFilter,
  type ValidationIssueSeverity,
} from './validation-issues-decode';

interface CursorFrame {
  readonly cursor: string | null;
  readonly afterRow: number;
}

const FIRST_PAGE: readonly CursorFrame[] = [{ cursor: null, afterRow: 0 }];

/**
 * FEAT-IMP-02 Slice B2 (D18, D20): session-bound, generation-scoped paged issue-line reader.
 * - Binds every response to `(importId, generation, owner)`.
 * - Aborts and ignores stale reads on filter change, pagination, report reload, unmount, or
 *   cross-tab session change (`storage` event).
 * - Resets page index and cursor stack to page 1 on any filter change or report reload.
 */
export function useValidationIssues({
  token,
  importId,
  reportToken,
  limit = VALIDATION_ISSUES_PAGE_LIMIT,
}: {
  token: string;
  importId: string;
  reportToken: unknown;
  limit?: number;
}) {
  const [filter, setFilter] = useState<ValidationIssueFilter>(EMPTY_ISSUE_FILTER);
  const [pageIndex, setPageIndex] = useState(0);
  const [outcome, setOutcome] = useState<ValidationIssuesOutcome | null>(null);
  const [loading, setLoading] = useState(true);

  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const filterRef = useRef<ValidationIssueFilter>(EMPTY_ISSUE_FILTER);
  const framesRef = useRef<readonly CursorFrame[]>(FIRST_PAGE);
  const pageIndexRef = useRef(0);

  const cancelInFlight = useCallback(() => {
    generationRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  const fetchPage = useCallback(
    (nextFilter: ValidationIssueFilter, frame: CursorFrame) => {
      cancelInFlight();
      const myGen = generationRef.current;
      const controller = new AbortController();
      controllerRef.current = controller;
      setLoading(true);

      void loadValidationIssues(
        screenOwner(token),
        {
          importId,
          filter: nextFilter,
          limit,
          cursor: frame.cursor,
          afterRow: frame.afterRow,
        },
        controller.signal
      ).then((next) => {
        if (controller.signal.aborted || myGen !== generationRef.current) return;
        setOutcome(next);
        setLoading(false);
      });
    },
    [cancelInFlight, importId, limit, token]
  );

  // Trigger page 1 read on mount and whenever a newly loaded A1 report replaces `reportToken`.
  useEffect(() => {
    if (!reportToken) {
      cancelInFlight();
      return;
    }
    let disposed = false;
    queueMicrotask(() => {
      if (disposed) return;
      framesRef.current = FIRST_PAGE;
      pageIndexRef.current = 0;
      setPageIndex(0);
      setOutcome(null);
      fetchPage(filterRef.current, FIRST_PAGE[0]);
    });
    return () => {
      disposed = true;
      cancelInFlight();
    };
  }, [reportToken, importId, token, fetchPage, cancelInFlight]);

  // Cancel any in-flight read immediately and hide stale rows if another tab changes the session.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: Event) => {
      if (!ownerChangeIn(event)) return;
      cancelInFlight();
      setOutcome({ kind: 'replaced', correlationId: clientRequestId() });
      setLoading(false);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [cancelInFlight]);

  const applyFilter = useCallback(
    (nextFilter: ValidationIssueFilter) => {
      filterRef.current = nextFilter;
      framesRef.current = FIRST_PAGE;
      pageIndexRef.current = 0;
      setFilter(nextFilter);
      setPageIndex(0);
      setOutcome(null);
      if (reportToken) fetchPage(nextFilter, FIRST_PAGE[0]);
    },
    [fetchPage, reportToken]
  );

  const setSeverity = useCallback(
    (severity: ValidationIssueSeverity | null) => {
      applyFilter({ ...filterRef.current, severity });
    },
    [applyFilter]
  );

  const setField = useCallback(
    (field: ValidationIssueField | null) => {
      applyFilter({ ...filterRef.current, field });
    },
    [applyFilter]
  );

  const setCode = useCallback(
    (code: ValidationIssueCode | null) => {
      applyFilter({ ...filterRef.current, code });
    },
    [applyFilter]
  );

  const clearFilters = useCallback(() => {
    applyFilter(EMPTY_ISSUE_FILTER);
  }, [applyFilter]);

  const nextPage = useCallback(() => {
    if (!reportToken || loading) return;
    const page = outcome?.kind === 'loaded' ? outcome.page : undefined;
    if (!page || !page.next_cursor || page.items.length === 0) return;
    const lastRow = page.items[page.items.length - 1].row_number;
    const nextIndex = pageIndexRef.current + 1;
    const nextFrame: CursorFrame = { cursor: page.next_cursor, afterRow: lastRow };
    framesRef.current = [...framesRef.current.slice(0, nextIndex), nextFrame];
    pageIndexRef.current = nextIndex;
    setPageIndex(nextIndex);
    fetchPage(filterRef.current, nextFrame);
  }, [fetchPage, loading, outcome, reportToken]);

  const prevPage = useCallback(() => {
    if (!reportToken || loading || pageIndexRef.current <= 0) return;
    const prevIndex = pageIndexRef.current - 1;
    const prevFrame = framesRef.current[prevIndex] ?? FIRST_PAGE[0];
    pageIndexRef.current = prevIndex;
    setPageIndex(prevIndex);
    fetchPage(filterRef.current, prevFrame);
  }, [fetchPage, loading, reportToken]);

  const retry = useCallback(() => {
    if (!reportToken || loading) return;
    const frame = framesRef.current[pageIndexRef.current] ?? FIRST_PAGE[0];
    fetchPage(filterRef.current, frame);
  }, [fetchPage, loading, reportToken]);

  const restartFirstPage = useCallback(() => {
    if (!reportToken) return;
    framesRef.current = FIRST_PAGE;
    pageIndexRef.current = 0;
    setPageIndex(0);
    setOutcome(null);
    fetchPage(filterRef.current, FIRST_PAGE[0]);
  }, [fetchPage, reportToken]);

  return {
    filter,
    pageNumber: pageIndex + 1,
    outcome,
    loading,
    hasPrev: pageIndex > 0,
    hasNext: outcome?.kind === 'loaded' && Boolean(outcome.page?.next_cursor),
    setSeverity,
    setField,
    setCode,
    applyFilter,
    clearFilters,
    nextPage,
    prevPage,
    retry,
    restartFirstPage,
  };
}
