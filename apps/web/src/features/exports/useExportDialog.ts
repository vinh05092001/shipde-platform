'use client';

import { useEffect, useRef, useState } from 'react';
import type { CreateExportJobRequest, ExportJobItem } from '@shipde/contracts';
import {
  createExport,
  getExport,
  isExportRequestError,
  newIdempotencyKey,
  type ExportCommand,
} from './api';
import {
  jobOutcome,
  requestProblem,
  type ExportDialogResource,
  type RequestProblem,
} from './export-state';

export type ExportDialogPhase =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'job'; job: ExportJobItem }
  | { kind: 'problem'; problem: RequestProblem; correlationId?: string; retry?: ExportCommand };

/**
 * Shared CSV export dialog state machine (FEAT-COM-05 B1/B2a). A submitted command is frozen with
 * its Idempotency-Key so "Thử lại" replays exactly what was sent; only the newest answer is shown.
 * A 403 locks the dialog on its status line through `onForbidden` before any body is read, so
 * neither a newer request nor an abort can discard it. Loading, a status check and a download each
 * lock the form.
 */
export function useExportDialog(
  resource: ExportDialogResource,
  /** Called whenever the API returns a job (created or re-checked), so a history can refresh. */
  onJob?: (job: ExportJobItem) => void
) {
  const [phase, setPhase] = useState<ExportDialogPhase>({ kind: 'idle' });
  const [forbidden, setForbidden] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const command = useRef<ExportCommand | null>(null);
  const sequence = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const jobListener = useRef(onJob);
  useEffect(() => {
    jobListener.current = onJob;
  }, [onJob]);

  // A 403 that arrives before its body ends the loading state at once.
  const loading = phase.kind === 'loading' && !forbidden;
  const locked = loading || forbidden || downloading || refreshing;

  // Closing (unmount) drops every in-flight answer; a parent re-render must not.
  useEffect(() => () => controller.current?.abort(), []);

  // Every request reports a 403 itself, before its body and whether or not it is still current.
  const lock = () => setForbidden(true);
  const begin = () => {
    controller.current?.abort();
    controller.current = new AbortController();
    return { signal: controller.current.signal, onForbidden: lock };
  };

  // A pending job keeps its command, so "Xuất CSV" with the same filters replays the same key.
  const show = (job: ExportJobItem) => {
    if (jobOutcome(job).kind !== 'pending') command.current = null;
    setPhase({ kind: 'job', job });
    jobListener.current?.(job);
  };

  const fail = (error: unknown, stale: boolean, sent?: ExportCommand) => {
    // A 403 already locked the dialog through onForbidden; only the newest answer is shown.
    if (!isExportRequestError(error) || stale) return;
    const problem = requestProblem(error, resource);
    if (!problem.retry) command.current = null;
    const retry = problem.retry ? sent : undefined;
    setPhase({ kind: 'problem', problem, correlationId: error.correlationId, retry });
  };

  const run = async (sent: ExportCommand) => {
    const id = ++sequence.current;
    const current = begin();
    setPhase({ kind: 'loading' });
    setCheckFailed(false);
    try {
      const job = await createExport(sent, current);
      if (id === sequence.current) show(job);
    } catch (error) {
      if (current.signal.aborted) return;
      fail(error, id !== sequence.current, sent);
    }
  };

  const submit = (body: CreateExportJobRequest) => {
    if (locked) return;
    if (!command.current || JSON.stringify(command.current.body) !== JSON.stringify(body))
      command.current = { body, key: newIdempotencyKey() };
    void run(command.current);
  };

  const retry = () => {
    if (locked || phase.kind !== 'problem' || !phase.retry) return;
    void run(phase.retry);
  };

  // A failed status check keeps the job and its command; only the check is offered again.
  const refresh = async (jobId: string) => {
    if (locked) return;
    const id = ++sequence.current;
    const current = begin();
    setRefreshing(true);
    setCheckFailed(false);
    try {
      const job = await getExport(jobId, current);
      if (id === sequence.current) show(job);
    } catch (error) {
      if (current.signal.aborted || !isExportRequestError(error) || error.status === 403) return;
      if (id === sequence.current) setCheckFailed(true);
    } finally {
      setRefreshing(false);
    }
  };

  const problem = phase.kind === 'problem' ? phase.problem : null;
  return {
    phase,
    problem,
    forbidden,
    /** The 403 body named a capability Ship Dễ switched off: show that instead of the role text. */
    capabilityOff: problem?.kind === 'capability_off' ? (problem.capability ?? null) : null,
    loading,
    locked,
    refreshing,
    checkFailed,
    downloading,
    setDownloading,
    lock,
    submit,
    retry,
    refresh,
  };
}
