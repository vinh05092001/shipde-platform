'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { FileDown, ShieldAlert } from 'lucide-react';
import type { ExportJobItem } from '@shipde/contracts';
import { Sheet } from '@/components/ui/sheet';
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
  warehouseExportBody,
  type RequestProblem,
  type WarehouseExportFilters,
  type WarehouseStatusFilter,
} from './export-state';
import { ExportResult } from './ExportResult';

type Phase =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'job'; job: ExportJobItem }
  | { kind: 'problem'; problem: RequestProblem; correlationId?: string; retry?: ExportCommand };

/**
 * FEAT-COM-05 Slice B1: export the caller's scoped warehouses as CSV. A submitted command is
 * frozen with its Idempotency-Key, so "Thử lại" replays exactly what was sent; only the newest
 * answer is shown. A 403 locks the dialog as soon as its status line arrives, through the api's
 * `onForbidden`, so neither a newer request nor an abort can discard it. Loading, a status check
 * and a download each lock the form. The shared Sheet (native modal dialog) traps focus and
 * returns it to the launcher on close.
 */
export function WarehouseExportDialog({ onClose }: { onClose: () => void }) {
  const domId = useId();
  const [filters, setFilters] = useState<WarehouseExportFilters>({ status: '', clamp: false });
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [forbidden, setForbidden] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const command = useRef<ExportCommand | null>(null);
  const sequence = useRef(0);
  const controller = useRef<AbortController | null>(null);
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
  };

  const fail = (error: unknown, stale: boolean, sent?: ExportCommand) => {
    // A 403 already locked the dialog through onForbidden; only the newest answer is shown.
    if (!isExportRequestError(error) || stale) return;
    const problem = requestProblem(error);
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

  const submit = () => {
    if (locked) return;
    const body = warehouseExportBody(filters);
    if (!command.current || JSON.stringify(command.current.body) !== JSON.stringify(body))
      command.current = { body, key: newIdempotencyKey() };
    void run(command.current);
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
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Xuất danh sách kho (CSV)"
      variant="command"
    >
      <div data-testid="warehouse-export-dialog">
        <form
          className="space-y-4 px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <fieldset disabled={locked} className="space-y-3">
            <div className="space-y-1">
              <label
                htmlFor={`${domId}-status`}
                className="block text-sm font-medium text-[var(--text-secondary)]"
              >
                Trạng thái kho
              </label>
              <select
                id={`${domId}-status`}
                className="modern-input w-full"
                value={filters.status}
                aria-invalid={problem?.statusInvalid || undefined}
                onChange={(event) =>
                  setFilters({ ...filters, status: event.target.value as WarehouseStatusFilter })
                }
              >
                <option value="">Tất cả trạng thái</option>
                <option value="active">Đang hoạt động</option>
                <option value="inactive">Tạm ngưng</option>
              </select>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4"
                checked={filters.clamp}
                aria-invalid={problem?.limitExceeded || undefined}
                onChange={(event) => setFilters({ ...filters, clamp: event.target.checked })}
              />
              <span>Nếu vượt giới hạn xuất, chỉ xuất phần đầu danh sách</span>
            </label>
          </fieldset>
          <p className="text-xs text-[var(--text-muted)]">
            Tệp chỉ gồm kho trong phạm vi của bạn. Số điện thoại và email bị che nếu bạn không có
            quyền xem đầy đủ.
          </p>
          <div aria-live="polite" data-testid="warehouse-export-outcome" className="space-y-3">
            {forbidden && (
              <div
                role="alert"
                data-testid="export-forbidden"
                className="flex items-start gap-2 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-3 text-sm text-[var(--status-risk-text)]"
              >
                <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <p>
                  Bạn chưa có quyền iam:shop_config nên không thể xuất danh sách kho. Liên hệ chủ
                  shop để được cấp quyền.
                </p>
              </div>
            )}
            {loading && (
              <p role="status" aria-busy="true" className="text-sm text-[var(--text-muted)]">
                Đang tạo tệp xuất…
              </p>
            )}
            {problem && problem.kind !== 'forbidden' && !forbidden && (
              <div
                role="alert"
                data-testid={`export-${problem.kind}`}
                className="space-y-2 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-3 text-sm text-[var(--status-risk-text)]"
              >
                <p>{problem.message}</p>
                {phase.kind === 'problem' && phase.correlationId && (
                  <p className="text-xs text-[var(--text-secondary)]">
                    Mã tra cứu: <span className="font-mono">{phase.correlationId}</span>
                  </p>
                )}
                {phase.kind === 'problem' && phase.retry && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={locked}
                    onClick={() => !locked && phase.retry && void run(phase.retry)}
                  >
                    Thử lại
                  </button>
                )}
              </div>
            )}
            {phase.kind === 'job' && (
              <ExportResult
                key={phase.job.id}
                job={phase.job}
                forbidden={forbidden}
                onForbidden={lock}
                refreshing={refreshing}
                checkFailed={checkFailed}
                downloading={downloading}
                onDownloading={setDownloading}
                onRefresh={() => void refresh(phase.job.id)}
              />
            )}
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button type="button" className="btn-secondary" onClick={onClose}>
              Đóng
            </button>
            <button
              type="submit"
              className="btn-primary inline-flex items-center gap-2"
              disabled={locked}
            >
              <FileDown aria-hidden="true" className="h-4 w-4" />
              {loading ? 'Đang xuất…' : 'Xuất CSV'}
            </button>
          </div>
        </form>
      </div>
    </Sheet>
  );
}
