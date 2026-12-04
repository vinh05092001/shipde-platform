'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { storedSessionToken } from '@/features/tracking/tracking-api';
import {
  fetchIssueCases,
  IssueError,
  openIssueCase,
  type IssueCaseList,
  type IssueOpened,
  type IssueType,
} from './issue-cases-api';
import { lookupReturn, type FoundReturn } from './return-lookup-api';

export interface IssueCommand {
  returnId: string;
  issueType: IssueType;
}

export type Answer<T> = { value: T } | { caught: unknown };
type Settled<T> = { value: T | null; error: IssueError | null };

/**
 * What an answer to a request sent with `token` shows (D16). Once the stored session is no longer
 * that token (another tab signed in or out), every answer is dropped as "session changed".
 */
export function settleAnswer<T>(answer: Answer<T>, token: string): Settled<T> {
  if (storedSessionToken() !== token) {
    return { value: null, error: new IssueError('session_changed') };
  }
  if ('value' in answer) return { value: answer.value, error: null };
  const error = answer.caught instanceof IssueError ? answer.caught : new IssueError('unavailable');
  return { value: null, error };
}

export interface OpenState {
  /** Kept while sending and while the outcome is unknown; a resend sends exactly this (D15). */
  command: IssueCommand | null;
  sending: boolean;
  uncertain: boolean;
  error: IssueError | null;
  done: (IssueOpened & IssueCommand) | null;
}

export const BLANK_OPEN: OpenState = {
  command: null,
  sending: false,
  uncertain: false,
  error: null,
  done: null,
};

/**
 * The open state after an answer to `command`. Only an answer that proves the outcome settles the
 * command; a lost or off-contract answer, a changed session or a 401 keeps it for a resend, which
 * is safe because a repeat returns the stored case (D4).
 */
export function afterOpen(
  command: IssueCommand,
  settled: Settled<IssueOpened>,
  wasUncertain: boolean
): OpenState {
  if (settled.value) return { ...BLANK_OPEN, done: { ...settled.value, ...command } };
  const error = settled.error ?? new IssueError('unavailable');
  const unknown =
    error.kind === 'unavailable' ||
    error.kind === 'session_changed' ||
    (error.kind === 'session' && wasUncertain);
  return { ...BLANK_OPEN, command: unknown ? command : null, uncertain: unknown, error };
}

/** How the return was found by waybill (B2, D20); null when its id was given directly. */
export type LookedUp = Pick<FoundReturn, 'waybill' | 'received'>;

export interface ListState {
  /** Empty while a waybill is looked up, and when that lookup failed. */
  returnId: string;
  /** The waybill the operator typed (B2); null when the return id was given directly. */
  waybill: string | null;
  found: LookedUp | null;
  loading: boolean;
  list: IssueCaseList | null;
  error: IssueError | null;
}

/**
 * Server state of the issue step for one session. Mount with `key` = token so another session
 * starts empty. Each load aborts the previous one; a 401 hands over to `onSessionEnded`.
 */
export function useReturnIssues(token: string, onSessionEnded: () => void) {
  const [view, setView] = useState<ListState | null>(null);
  const [open, setOpenState] = useState<OpenState>(BLANK_OPEN);
  const openNow = useRef<OpenState>(BLANK_OPEN);
  const listAbort = useRef<AbortController | null>(null);
  const openAbort = useRef<AbortController | null>(null);
  const lastFound = useRef<{ returnId: string; found: LookedUp | null } | null>(null);
  const ended = useRef(onSessionEnded);
  useEffect(() => {
    ended.current = onSessionEnded;
  }, [onSessionEnded]);
  useEffect(
    () => () => {
      listAbort.current?.abort();
      openAbort.current?.abort();
    },
    []
  );

  const setOpen = (next: OpenState) => {
    openNow.current = next;
    setOpenState(next);
  };

  const load = useCallback(
    (returnId: string, found: LookedUp | null = null) => {
      listAbort.current?.abort();
      const ctl = new AbortController();
      listAbort.current = ctl;
      const waybill = found?.waybill ?? null;
      lastFound.current = { returnId, found };
      setView({ returnId, waybill, found, loading: true, list: null, error: null });
      const settle = (answer: Answer<IssueCaseList>) => {
        if (ctl.signal.aborted) return;
        const { value, error } = settleAnswer(answer, token);
        if (error?.kind === 'session') ended.current();
        setView({ returnId, waybill, found, loading: false, list: value, error });
      };
      fetchIssueCases(token, returnId, ctl.signal).then(
        (value) => settle({ value }),
        (caught: unknown) => settle({ caught })
      );
    },
    [token]
  );

  /** B2 (D20): find the return of a waybill, then load its cases as `load` does. */
  const find = useCallback(
    (waybill: string) => {
      listAbort.current?.abort();
      const ctl = new AbortController();
      listAbort.current = ctl;
      const base = { returnId: '', waybill, found: null, list: null };
      setView({ ...base, loading: true, error: null });
      const settle = (answer: Answer<FoundReturn>) => {
        if (ctl.signal.aborted) return;
        const { value, error } = settleAnswer(answer, token);
        if (value)
          return load(value.returnId, { waybill: value.waybill, received: value.received });
        if (error?.kind === 'session') ended.current();
        setView({ ...base, loading: false, error });
      };
      lookupReturn(token, waybill, ctl.signal).then(
        (value) => settle({ value }),
        (caught: unknown) => settle({ caught })
      );
    },
    [token, load]
  );

  const submit = useCallback(
    (command: IssueCommand) => {
      const current = openNow.current;
      if (current.sending) return;
      // An unsettled command must be resent as it is before a different one can go out.
      if (current.command && current.command !== command) return;
      const wasUncertain = current.uncertain;
      const ctl = new AbortController();
      openAbort.current = ctl;
      setOpen({ ...BLANK_OPEN, command, sending: true, uncertain: wasUncertain });
      const settle = (answer: Answer<IssueOpened>) => {
        if (ctl.signal.aborted) return;
        const settled = settleAnswer(answer, token);
        setOpen(afterOpen(command, settled, wasUncertain));
        if (settled.error?.kind === 'session') return ended.current();
        // Keep the waybill it was found by when the list reloads for the same return.
        const kept = lastFound.current;
        if (settled.value)
          load(command.returnId, kept?.returnId === command.returnId ? kept.found : null);
      };
      openIssueCase(token, command.returnId, command.issueType, ctl.signal).then(
        (value) => settle({ value }),
        (caught: unknown) => settle({ caught })
      );
    },
    [token, load]
  );

  return {
    view,
    open,
    load,
    find,
    submit,
    resend: () => {
      const { command, sending } = openNow.current;
      if (command && !sending) submit(command);
    },
    dismiss: () => setOpen({ ...openNow.current, done: null, error: null }),
  };
}
