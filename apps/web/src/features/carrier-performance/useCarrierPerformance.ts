'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  CarrierPerformanceError,
  type CarrierPerformancePayload,
  fetchCarrierPerformance,
  type RequestedWindow,
  validateWindowInput,
  type WindowFieldIssue,
} from './api';

export type ReportView =
  | { phase: 'loading' }
  | { phase: 'ready'; report: CarrierPerformancePayload }
  | { phase: 'failed'; error: CarrierPerformanceError };

/** Pure session guard (D15): a 401 signs out only when it answered the currently stored token. */
export function answeredStoredSession(
  requestToken: string | null,
  storedToken: string | null
): boolean {
  return Boolean(requestToken && storedToken && requestToken === storedToken);
}

/** Pure stale-window check (D13): draft inputs differ from the currently displayed report window. */
export function isDraftWindowStale(view: ReportView, draftFrom: string, draftTo: string): boolean {
  if (view.phase !== 'ready') return false;
  const from = draftFrom.trim();
  const to = draftTo.trim();
  return from !== view.report.data.from || to !== view.report.data.to;
}

/**
 * Pure request-order guard (D13): an answer applies only when its request is still the latest
 * sequence, was not aborted, and belongs to the active session token.
 */
export function canApplyResponse(
  aborted: boolean,
  responseSeq: number,
  currentSeq: number
): boolean {
  return !aborted && responseSeq === currentSeq;
}

/**
 * Reads the report window from a page query string (`?from=YYYY-MM-DD&to=YYYY-MM-DD`).
 * Any value the client check would reject falls back to the default window (null).
 */
export function readReportWindow(search: string): RequestedWindow | null {
  const params = new URLSearchParams(search);
  const check = validateWindowInput(params.get('from') ?? '', params.get('to') ?? '');
  return check.ok ? check.window : null;
}

/** Writes the report window into a query string, keeping every unrelated parameter. */
export function reportWindowParams(asked: RequestedWindow | null, search = ''): URLSearchParams {
  const params = new URLSearchParams(search);
  for (const key of ['from', 'to'] as const) {
    const value = asked?.[key];
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params;
}

/** A window missing either end is completed by the server, so the inputs sync to its answer. */
const isOpenWindow = (asked: RequestedWindow | null) => asked === null || !asked.from || !asked.to;

const initialWindow = () =>
  typeof window === 'undefined' ? null : readReportWindow(window.location.search);

const asError = (caught: unknown) =>
  caught instanceof CarrierPerformanceError
    ? caught
    : new CarrierPerformanceError('unavailable', null);

/**
 * Stateful read controller for SCR-REPORT-01 (`/reports`).
 * Mount inside `<CarrierPerformancePanel key={token} />` so switching accounts starts fresh.
 * Every window change or reload aborts any previous in-flight request and advances `requestSeq`,
 * preventing an older response from ever overwriting a newer window.
 */
export function useCarrierPerformance(token: string, onExpired: () => void) {
  // The URL is the source of the opening window, so reload, Back and Forward restore it.
  const [openingWindow] = useState(initialWindow);
  const [view, setView] = useState<ReportView>({ phase: 'loading' });
  const [draftFrom, setDraftFrom] = useState(openingWindow?.from ?? '');
  const [draftTo, setDraftTo] = useState(openingWindow?.to ?? '');
  const [clientIssues, setClientIssues] = useState<WindowFieldIssue[]>([]);
  const [requestedWindow, setRequestedWindow] = useState<RequestedWindow | null>(openingWindow);

  const inFlight = useRef<AbortController | null>(null);
  const requestSeq = useRef(0);
  const activeRequest = useRef<{ window: RequestedWindow | null; recordInUrl: boolean }>({
    window: null,
    recordInUrl: false,
  });

  const startFetch = useCallback(
    (asked: RequestedWindow | null, syncInputsOnSuccess: boolean, recordInUrl = false) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      requestSeq.current += 1;
      const seq = requestSeq.current;
      activeRequest.current = { window: asked, recordInUrl };

      const onStatus = (status: number) => {
        if (status === 401) onExpired();
      };

      fetchCarrierPerformance(token, asked, onStatus, controller.signal).then(
        (report) => {
          if (!canApplyResponse(controller.signal.aborted, seq, requestSeq.current)) return;
          if (
            typeof window !== 'undefined' &&
            !answeredStoredSession(token, storedSessionToken())
          ) {
            setView({
              phase: 'failed',
              error: new CarrierPerformanceError('expired', report.correlationId),
            });
            return;
          }
          setView({ phase: 'ready', report });
          if (recordInUrl && typeof window !== 'undefined') {
            // Only an accepted window becomes a history entry; rejected drafts stay local.
            const url = new URL(window.location.href);
            url.search = reportWindowParams(asked, url.search).toString();
            if (url.href !== window.location.href) window.history.pushState(null, '', url);
            activeRequest.current.recordInUrl = false;
          }
          if (syncInputsOnSuccess) {
            setDraftFrom(report.data.from);
            setDraftTo(report.data.to);
          }
        },
        (caught: unknown) => {
          if (!canApplyResponse(controller.signal.aborted, seq, requestSeq.current)) return;
          setView({ phase: 'failed', error: asError(caught) });
        }
      );
    },
    [token, onExpired]
  );

  // Initial load of the URL window (or the default); state updates happen only when it settles.
  useEffect(() => {
    startFetch(openingWindow, isOpenWindow(openingWindow));
    return () => {
      inFlight.current?.abort();
    };
  }, [startFetch, openingWindow]);

  // Back/Forward: restore the window recorded in the URL without adding a new entry.
  useEffect(() => {
    const restore = () => {
      const asked = readReportWindow(window.location.search);
      setClientIssues([]);
      setDraftFrom(asked?.from ?? '');
      setDraftTo(asked?.to ?? '');
      setRequestedWindow(asked);
      setView({ phase: 'loading' });
      startFetch(asked, isOpenWindow(asked));
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [startFetch]);

  const updateFrom = useCallback((value: string) => {
    setDraftFrom(value);
    setClientIssues([]);
  }, []);

  const updateTo = useCallback((value: string) => {
    setDraftTo(value);
    setClientIssues([]);
  }, []);

  const applyWindow = useCallback(() => {
    const check = validateWindowInput(draftFrom, draftTo);
    if (!check.ok) {
      setClientIssues(check.issues);
      return false;
    }
    setClientIssues([]);
    setRequestedWindow(check.window);
    setView({ phase: 'loading' });
    startFetch(check.window, isOpenWindow(check.window), true);
    return true;
  }, [draftFrom, draftTo, startFetch]);

  const resetDefault = useCallback(() => {
    setClientIssues([]);
    setDraftFrom('');
    setDraftTo('');
    setRequestedWindow(null);
    setView({ phase: 'loading' });
    startFetch(null, true, true);
  }, [startFetch]);

  const retry = useCallback(() => {
    setClientIssues([]);
    const { window: asked, recordInUrl } = activeRequest.current;
    setView({ phase: 'loading' });
    startFetch(asked, isOpenWindow(asked), recordInUrl);
  }, [startFetch]);

  const staleDraft = isDraftWindowStale(view, draftFrom, draftTo);

  return {
    view,
    draftFrom,
    draftTo,
    clientIssues,
    requestedWindow,
    staleDraft,
    updateFrom,
    updateTo,
    applyWindow,
    resetDefault,
    retry,
  };
}
