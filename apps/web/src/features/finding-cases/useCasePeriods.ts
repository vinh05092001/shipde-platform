'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { screenOwner } from '../claim-policies/session-request';
import { requestPeriods, type PeriodsOutcome, type ShownCase } from './case-periods-api';
import { PERIODS_LOADING, afterCarry, type PeriodsState } from './case-periods';

// Cases with a carry in flight in this tab. Checked and set synchronously, so a second press
// (double click, Enter) sends nothing before React re-renders (FEAT-CAS-04 D13).
const carrying = new Set<string>();

/**
 * Server state of one case's periods section (FEAT-CAS-04 Slice B). Mount with `key` = token and
 * case id so another session or case starts empty. Each read aborts the previous one; a 401 for
 * the stored session calls `onSessionInvalid` with its lookup code (D11).
 */
export function useCasePeriods(
  token: string,
  shown: ShownCase,
  onSessionInvalid: (correlationId: string) => void
) {
  const [state, setState] = useState<PeriodsState>(PERIODS_LOADING);
  const mounted = useRef(true);
  const readAbort = useRef<AbortController | null>(null);
  const ended = useRef(onSessionInvalid);
  useEffect(() => {
    ended.current = onSessionInvalid;
  }, [onSessionInvalid]);
  const { id, finding_id } = shown;

  const settle = useCallback((outcome: PeriodsOutcome, next: (s: PeriodsState) => PeriodsState) => {
    if (outcome.kind === 'session') ended.current(outcome.correlationId);
    if (mounted.current) setState(next);
  }, []);

  /** Starts a read; the previous one is aborted. State is only set when the answer arrives. */
  const start = useCallback(() => {
    readAbort.current?.abort();
    const ctl = new AbortController();
    readAbort.current = ctl;
    requestPeriods(screenOwner(token), { id, finding_id }, null, ctl.signal).then(
      (list) => {
        if (!ctl.signal.aborted) settle(list, () => ({ ...PERIODS_LOADING, list }));
      },
      () => {} // aborted: a newer read or the unmount owns the section
    );
  }, [token, id, finding_id, settle]);

  /** "Thử lại" on the error state: back to loading, then read again. */
  const reload = useCallback(() => {
    setState(PERIODS_LOADING);
    start();
  }, [start]);

  useEffect(() => {
    mounted.current = true;
    start();
    return () => {
      mounted.current = false;
      readAbort.current?.abort();
    };
  }, [start]);

  const carry = useCallback(
    (period: string) => {
      if (carrying.has(id)) return;
      carrying.add(id);
      setState((s) => ({ ...s, carrying: period, carry: null }));
      // Never aborted: an answer that arrives after the section left is simply not shown.
      requestPeriods(screenOwner(token), { id, finding_id }, period, new AbortController().signal)
        .then((outcome) => settle(outcome, (s) => afterCarry(s, period, outcome)))
        .finally(() => carrying.delete(id));
    },
    [token, id, finding_id, settle]
  );

  return { state, reload, carry };
}
