'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { screenOwner } from '../claim-policies/session-request';
import { subscribeCaseOutcome } from './case-updates';
import { LOADING, afterOpen, afterRead, type PanelState } from './case-panel-state';
import { requestCase, type CaseOutcome } from './finding-case-api';

// Findings with an open in flight in this tab. Checked and set synchronously, so a second press
// (double click, Enter) sends nothing before React re-renders, even from a remounted panel (D13).
const opening = new Set<string>();

/**
 * Server state of one finding's case panel. Mount with `key` = token and finding id so another
 * session or finding starts empty. Each read aborts the previous one; a 401 for the stored session
 * calls `onSessionInvalid` with its lookup code (D11).
 */
export function useFindingCase(
  token: string,
  findingId: string,
  onSessionInvalid: (correlationId: string) => void
) {
  const [state, setState] = useState<PanelState>(LOADING);
  const mounted = useRef(true);
  const readAbort = useRef<AbortController | null>(null);
  const ended = useRef(onSessionInvalid);
  useEffect(() => {
    ended.current = onSessionInvalid;
  }, [onSessionInvalid]);

  const settle = useCallback((outcome: CaseOutcome, next: (s: PanelState) => PanelState) => {
    // sessionRequest only reports `session` for the still-stored token: that session is over.
    if (outcome.kind === 'session') ended.current(outcome.correlationId);
    if (mounted.current) setState(next);
  }, []);

  // A section's own request (FEAT-CAS-03 D11) settles the panel like a read.
  useEffect(
    () => subscribeCaseOutcome(findingId, (o) => settle(o, () => afterRead(o))),
    [findingId, settle]
  );

  /** Starts a read; the previous one is aborted. The state is already LOADING or set by `read`. */
  const start = useCallback(() => {
    readAbort.current?.abort();
    const ctl = new AbortController();
    readAbort.current = ctl;
    requestCase(screenOwner(token), findingId, 'GET', ctl.signal).then(
      (outcome) => {
        if (!ctl.signal.aborted) settle(outcome, () => afterRead(outcome));
      },
      () => {} // aborted: a newer read or the unmount owns the panel
    );
  }, [token, findingId, settle]);

  /** "Thử lại" on the error state: back to loading, then read again. */
  const read = useCallback(() => {
    setState(LOADING);
    start();
  }, [start]);

  // The panel mounts in LOADING (keyed by token and finding), so the first read sets no state here.
  useEffect(() => {
    mounted.current = true;
    start();
    return () => {
      mounted.current = false;
      readAbort.current?.abort();
    };
  }, [start]);

  const open = useCallback(() => {
    if (opening.has(findingId)) return;
    opening.add(findingId);
    setState((s) => ({ ...s, opening: true, open: null }));
    // Never aborted: an answer that arrives after the panel left is simply not shown.
    requestCase(screenOwner(token), findingId, 'POST', new AbortController().signal)
      .then((outcome) => settle(outcome, (s) => afterOpen(s, outcome)))
      .finally(() => opening.delete(findingId));
  }, [token, findingId, settle]);

  return { state, read, open };
}
