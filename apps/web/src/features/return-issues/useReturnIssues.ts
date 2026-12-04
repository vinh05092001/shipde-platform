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

export interface ListState {
  returnId: string;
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
    (returnId: string) => {
      listAbort.current?.abort();
      const ctl = new AbortController();
      listAbort.current = ctl;
      setView({ returnId, loading: true, list: null, error: null });
      const settle = (answer: Answer<IssueCaseList>) => {
        if (ctl.signal.aborted) return;
        const { value, error } = settleAnswer(answer, token);
        if (error?.kind === 'session') ended.current();
        setView({ returnId, loading: false, list: value, error });
      };
      fetchIssueCases(token, returnId, ctl.signal).then(
        (value) => settle({ value }),
        (caught: unknown) => settle({ caught })
      );
    },
    [token]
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
        if (settled.value) load(command.returnId);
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
    submit,
    resend: () => {
      const { command, sending } = openNow.current;
      if (command && !sending) submit(command);
    },
    dismiss: () => setOpen({ ...openNow.current, done: null, error: null }),
  };
}
