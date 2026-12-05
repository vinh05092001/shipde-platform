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
  const [view, setView] = useState<ReportView>({ phase: 'loading' });
  const [draftFrom, setDraftFrom] = useState('');
  const [draftTo, setDraftTo] = useState('');
  const [clientIssues, setClientIssues] = useState<WindowFieldIssue[]>([]);
  const [requestedWindow, setRequestedWindow] = useState<RequestedWindow | null>(null);

  const inFlight = useRef<AbortController | null>(null);
  const requestSeq = useRef(0);
  const activeWindowRef = useRef<RequestedWindow | null>(null);

  const startFetch = useCallback(
    (asked: RequestedWindow | null, syncInputsOnSuccess: boolean) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      requestSeq.current += 1;
      const seq = requestSeq.current;
      activeWindowRef.current = asked;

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

  // Initial default-window load; state updates happen only when the fetch settles.
  useEffect(() => {
    startFetch(null, true);
    return () => {
      inFlight.current?.abort();
    };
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
    startFetch(check.window, check.window === null || !check.window.from || !check.window.to);
    return true;
  }, [draftFrom, draftTo, startFetch]);

  const resetDefault = useCallback(() => {
    setClientIssues([]);
    setDraftFrom('');
    setDraftTo('');
    setRequestedWindow(null);
    setView({ phase: 'loading' });
    startFetch(null, true);
  }, [startFetch]);

  const retry = useCallback(() => {
    setClientIssues([]);
    const asked = activeWindowRef.current;
    setView({ phase: 'loading' });
    startFetch(asked, asked === null || !asked.from || !asked.to);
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
