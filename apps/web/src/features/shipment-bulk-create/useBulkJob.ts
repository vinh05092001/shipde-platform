'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BulkError,
  newBulkKey,
  readJob,
  startJob,
  type BulkJob,
  type BulkRowInput,
  type FrozenBatch,
} from './bulk-api';
import { readBatch, readSelection, writeBatch, writeSelection } from './bulk-store';

export const POLL_MS = 2000;

export interface BulkState {
  /** The key and rows this tab sent; the only start request from now on (D17). */
  frozen: FrozenBatch | null;
  job: BulkJob | null;
  error: BulkError | null;
  busy: boolean;
  /** The batch could not be kept for a page reload, so nothing was sent (fail closed). */
  unprepared: boolean;
}

/** The bulk create job of this tab for one signed-in session (D17, D18). */
export function useBulkJob(token: string, onExpired: () => void) {
  const [state, setState] = useState<BulkState>(() => ({
    frozen: readBatch(token),
    job: null,
    error: null,
    busy: false,
    unprepared: false,
  }));
  const inFlight = useRef<AbortController | null>(null);
  const expired = useRef(onExpired);
  useEffect(() => {
    expired.current = onExpired;
  }, [onExpired]);
  useEffect(() => () => inFlight.current?.abort(), []);

  const run = useCallback(
    async (frozen: FrozenBatch, read: boolean) => {
      if (inFlight.current && !inFlight.current.signal.aborted) return;
      const controller = new AbortController();
      inFlight.current = controller;
      setState((s) => ({ ...s, frozen, busy: true, error: null, unprepared: false }));
      const onStatus = (status: number) => {
        if (status === 401) expired.current();
      };
      try {
        const job =
          read && frozen.jobId
            ? await readJob(token, { ...frozen, jobId: frozen.jobId }, controller.signal, onStatus)
            : await startJob(token, frozen, controller.signal, onStatus);
        const kept = { ...frozen, jobId: job.job_id };
        // The key and rows are already stored; a refused write only loses the id (a reload resends).
        if (frozen.jobId === null) writeBatch(token, kept);
        setState((s) => ({ ...s, frozen: kept, job, busy: false }));
      } catch (caught) {
        if (controller.signal.aborted) return;
        const error = caught instanceof BulkError ? caught : new BulkError('unknown', null);
        setState((s) => ({ ...s, error, busy: false }));
      } finally {
        if (inFlight.current === controller) inFlight.current = null;
      }
    },
    [token]
  );

  // A reopened tab reads its job by id; a batch never answered waits for an explicit resend.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (state.frozen?.jobId) void run(state.frozen, true);
  }, [state.frozen, run]);

  // D18: a running job is read again every POLL_MS until it stops running or a read fails.
  const { frozen, job, error, busy } = state;
  useEffect(() => {
    if (!frozen || job?.next_action !== 'POLL' || error || busy) return;
    const timer = setTimeout(() => void run(frozen, true), POLL_MS);
    return () => clearTimeout(timer);
  }, [frozen, job, error, busy, run]);

  /** A first send: a new key, stored with the rows before the request leaves. */
  const send = (rows: BulkRowInput[]) => {
    if (state.frozen || state.busy || rows.length === 0) return;
    const next = { key: newBulkKey(), rows, jobId: null };
    if (!writeBatch(token, next)) {
      setState((s) => ({ ...s, unprepared: true }));
      return;
    }
    void run(next, false);
  };

  /** Resends exactly the frozen key and rows; the API replays each row's command (D12). */
  const resend = () => {
    if (state.frozen) void run(state.frozen, false);
  };

  /** Reads the job again after a failed read. */
  const refresh = () => {
    if (state.frozen?.jobId) void run(state.frozen, true);
  };

  /** Only a finished job with nothing left to confirm ends the batch and its rows' selection. */
  const finish = () => {
    if (!state.frozen || state.job?.status !== 'COMPLETED' || state.job.next_action !== null)
      return;
    const sent = new Set(state.frozen.rows.map((r) => r.draft_id.toLowerCase()));
    const left = readSelection(token).filter((s) => !sent.has(s.draft_id.toLowerCase()));
    if (!writeBatch(token, null)) return;
    writeSelection(token, left);
    setState({ frozen: null, job: null, error: null, busy: false, unprepared: false });
  };

  /**
   * A start refused with 400 or 409 before any job answered: the same key and rows can only be
   * refused again and no job of this batch exists, so the batch may be let go (the selection stays).
   */
  const release = () => {
    const kind = state.error?.kind;
    if (state.job || (kind !== 'rejected' && kind !== 'key_conflict')) return;
    if (!writeBatch(token, null)) return;
    setState({ frozen: null, job: null, error: null, busy: false, unprepared: false });
  };

  return { state, send, resend, refresh, finish, release };
}
