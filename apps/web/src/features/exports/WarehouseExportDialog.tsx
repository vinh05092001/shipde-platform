'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { FileDown, ShieldAlert, X } from 'lucide-react';
import type { ExportJobItem } from '@shipde/contracts';
import {
  createExport,
  getExport,
  isExportRequestError,
  newIdempotencyKey,
  type ExportCommand,
} from './api';
import {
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
 * answer is shown, and a 403 locks the dialog even when it answers an older request.
 */
export function WarehouseExportDialog({ onClose }: { onClose: () => void }) {
  const domId = useId();
  const [filters, setFilters] = useState<WarehouseExportFilters>({ status: '', clamp: false });
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [forbidden, setForbidden] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const command = useRef<ExportCommand | null>(null);
  const sequence = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const loading = phase.kind === 'loading';

  // Closing (unmount) drops every in-flight answer; a parent re-render must not.
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const fail = (error: unknown, stale: boolean, sent?: ExportCommand) => {
    if (!isExportRequestError(error)) return;
    if (error.status === 403) setForbidden(true);
    if (stale) return;
    const problem = requestProblem(error);
    if (!problem.retry) command.current = null;
    const retry = problem.retry ? sent : undefined;
    setPhase({ kind: 'problem', problem, correlationId: error.correlationId, retry });
  };

  const run = async (sent: ExportCommand) => {
    const id = ++sequence.current;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setPhase({ kind: 'loading' });
    try {
      const job = await createExport(sent, current.signal);
      if (id !== sequence.current) return;
      command.current = null;
      setPhase({ kind: 'job', job });
    } catch (error) {
      if (current.signal.aborted) return;
      fail(error, id !== sequence.current, sent);
    }
  };

  const submit = () => {
    if (loading || forbidden) return;
    const body = warehouseExportBody(filters);
    if (!command.current || JSON.stringify(command.current.body) !== JSON.stringify(body))
      command.current = { body, key: newIdempotencyKey() };
    void run(command.current);
  };

  const refresh = async (jobId: string) => {
    if (refreshing || forbidden) return;
    const id = ++sequence.current;
    setRefreshing(true);
    try {
      const job = await getExport(jobId);
      if (id === sequence.current) setPhase({ kind: 'job', job });
    } catch (error) {
      fail(error, id !== sequence.current);
    } finally {
      setRefreshing(false);
    }
  };

  const problem = phase.kind === 'problem' ? phase.problem : null;
  const titleId = `${domId}-title`;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="warehouse-export-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4"
    >
      <div className="my-8 w-full max-w-lg rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3">
          <h2 id={titleId} className="text-base font-semibold text-[var(--text-primary)]">
            Xuất danh sách kho (CSV)
          </h2>
          <button
            type="button"
            className="btn-secondary"
            aria-label="Đóng hộp thoại xuất"
            onClick={onClose}
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        <form
          className="space-y-4 px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <fieldset disabled={loading || forbidden} className="space-y-3">
            <div className="space-y-1">
              <label
                htmlFor={`${domId}-status`}
                className="block text-sm font-medium text-[var(--text-secondary)]"
              >
                Trạng thái kho
              </label>
              <select
                id={`${domId}-status`}
                autoFocus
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
                    onClick={() => phase.retry && void run(phase.retry)}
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
                onForbidden={() => setForbidden(true)}
                refreshing={refreshing}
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
              disabled={loading || forbidden}
            >
              <FileDown aria-hidden="true" className="h-4 w-4" />
              {loading ? 'Đang xuất…' : 'Xuất CSV'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
