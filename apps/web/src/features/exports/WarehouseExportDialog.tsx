'use client';

import React, { useId, useState } from 'react';
import { FileDown, ShieldAlert } from 'lucide-react';
import { Sheet } from '@/components/ui/sheet';
import { CapabilityOffPanel } from '@/features/shop-entitlements/capability-off';
import {
  forbiddenMessageFor,
  warehouseExportBody,
  type WarehouseExportFilters,
  type WarehouseStatusFilter,
} from './export-state';
import { ExportResult } from './ExportResult';
import { useExportDialog } from './useExportDialog';

/**
 * FEAT-COM-05 Slice B1: export the caller's scoped warehouses as CSV. Shares `useExportDialog`
 * for frozen-command idempotency, status-line 403 locks, abort-on-close, and form locking during
 * loading/check/download. The shared Sheet (native modal dialog) traps focus and returns it to
 * the launcher on close.
 */
export function WarehouseExportDialog({
  onClose,
  onExported,
}: {
  onClose: () => void;
  /** QA 09/12: refresh an export history as soon as the API returns the job. */
  onExported?: () => void;
}) {
  const domId = useId();
  const [filters, setFilters] = useState<WarehouseExportFilters>({ status: '', clamp: false });
  const dialog = useExportDialog('warehouses', onExported);
  const {
    phase,
    problem,
    forbidden,
    capabilityOff,
    loading,
    locked,
    refreshing,
    checkFailed,
    downloading,
  } = dialog;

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
            dialog.submit(warehouseExportBody(filters));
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
            {forbidden && capabilityOff && (
              <CapabilityOffPanel
                capability={capabilityOff}
                correlationId={phase.kind === 'problem' ? (phase.correlationId ?? null) : null}
              />
            )}
            {forbidden && !capabilityOff && (
              <div
                role="alert"
                data-testid="export-forbidden"
                className="flex items-start gap-2 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-3 text-sm text-[var(--status-risk-text)]"
              >
                <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <p>{forbiddenMessageFor('warehouses')}</p>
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
                    onClick={dialog.retry}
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
                onForbidden={dialog.lock}
                refreshing={refreshing}
                checkFailed={checkFailed}
                downloading={downloading}
                onDownloading={dialog.setDownloading}
                onRefresh={() => void dialog.refresh(phase.job.id)}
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
