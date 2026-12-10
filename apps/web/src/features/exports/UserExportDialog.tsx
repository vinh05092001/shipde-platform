'use client';

import React, { useId, useState } from 'react';
import { FileDown, ShieldAlert } from 'lucide-react';
import { Sheet } from '@/components/ui/sheet';
import { CapabilityOffPanel } from '@/features/shop-entitlements/capability-off';
import {
  USER_EXPORT_ROLE_OPTIONS,
  USER_EXPORT_STATUS_OPTIONS,
  forbiddenMessageFor,
  userExportBody,
  type UserExportFilters,
  type UserExportRoleFilter,
  type UserExportStatusFilter,
} from './export-state';
import { ExportResult } from './ExportResult';
import { useExportDialog } from './useExportDialog';

/**
 * FEAT-COM-05 Slice B2a (AC-COM-05-14): export tenant users as CSV from `/settings/users`.
 * Reuses `useExportDialog`, `ExportResult`, `api.ts` and the shared `Sheet` modal dialog so focus
 * trap/return, frozen-key idempotency, status-line 403 locks and loading/check/download locks
 * behave consistently with Slice B1 without replacing `/settings/users` page state.
 */
export function UserExportDialog({
  onClose,
  onExported,
}: {
  onClose: () => void;
  /** QA 09/12: refresh an export history as soon as the API returns the job. */
  onExported?: () => void;
}) {
  const domId = useId();
  const [filters, setFilters] = useState<UserExportFilters>({
    role: '',
    status: '',
    clamp: false,
  });
  const dialog = useExportDialog('users', onExported);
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
      title="Xuất danh sách người dùng (CSV)"
      variant="command"
    >
      <div data-testid="user-export-dialog">
        <form
          className="space-y-4 px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            dialog.submit(userExportBody(filters));
          }}
        >
          <fieldset disabled={locked} className="space-y-3">
            <div className="space-y-1">
              <label
                htmlFor={`${domId}-role`}
                className="block text-sm font-medium text-[var(--text-secondary)]"
              >
                Vai trò người dùng
              </label>
              <select
                id={`${domId}-role`}
                className="modern-input w-full"
                value={filters.role}
                aria-invalid={problem?.roleInvalid || undefined}
                onChange={(event) =>
                  setFilters({ ...filters, role: event.target.value as UserExportRoleFilter })
                }
              >
                {USER_EXPORT_ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value || 'all'} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label
                htmlFor={`${domId}-status`}
                className="block text-sm font-medium text-[var(--text-secondary)]"
              >
                Trạng thái tài khoản
              </label>
              <select
                id={`${domId}-status`}
                className="modern-input w-full"
                value={filters.status}
                aria-invalid={problem?.statusInvalid || undefined}
                onChange={(event) =>
                  setFilters({ ...filters, status: event.target.value as UserExportStatusFilter })
                }
              >
                {USER_EXPORT_STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value || 'all'} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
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
            Tệp chỉ gồm người dùng thuộc cửa hàng của bạn. Email và số điện thoại được che tự động
            nếu bạn không có quyền xem đầy đủ (pii:unmask).
          </p>
          <div aria-live="polite" data-testid="user-export-outcome" className="space-y-3">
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
                <p>{forbiddenMessageFor('users')}</p>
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
