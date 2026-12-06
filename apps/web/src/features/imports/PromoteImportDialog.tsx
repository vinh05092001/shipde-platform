'use client';

import React, { useState } from 'react';
import type { ImportTemplateType } from '@shipde/contracts';
import { Sheet } from '@/components/ui/sheet';
import type { ImportDetailView } from './detail-api';
import { IMPORT_TEMPLATE_LABEL, type ImportRequestError } from './import-state';
import { FOCUS_RING } from './ImportFeedback';
import { promoteErrorCopy, type PromoteRequestError } from './promote-api';

export interface ReconcileFeedback {
  readonly kind: 'still_staged' | 'error';
  readonly error?: ImportRequestError;
}

/** Explicit confirmation dialog for POST /imports/{id}/promote (Slice B1d). */
export function PromoteImportDialog({
  detail,
  templateType,
  pending,
  reconciling,
  activeError,
  reconcileFeedback,
  onConfirm,
  onReconcile,
  onClose,
}: {
  detail: ImportDetailView;
  templateType: ImportTemplateType;
  pending: boolean;
  reconciling: boolean;
  activeError: PromoteRequestError | null;
  reconcileFeedback: ReconcileFeedback | null;
  onConfirm: () => void;
  onReconcile: () => void;
  onClose: () => void;
}) {
  const [checked, setChecked] = useState(false);
  const [missingCheck, setMissingCheck] = useState(false);
  const busy = pending || reconciling;
  const isConflict = activeError?.kind === 'conflict';
  const isUncertain = activeError?.kind === 'uncertain';
  const retryBlocked = isUncertain && reconcileFeedback?.kind !== 'still_staged';
  const alreadyConfirmed = isConflict || isUncertain;
  const hasPriorPromoted = detail.revisions.some(
    (rev) => rev.id !== detail.id && rev.status === 'PROMOTED'
  );
  const copy = activeError ? promoteErrorCopy(activeError, templateType) : null;
  const label = IMPORT_TEMPLATE_LABEL[templateType];

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || retryBlocked) return;
    if (!alreadyConfirmed && !checked) {
      setMissingCheck(true);
      return;
    }
    setMissingCheck(false);
    onConfirm();
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={`Xác nhận áp dụng danh sách ${label}`}
      variant="command"
    >
      <form
        data-testid="import-promote-dialog"
        onSubmit={handleSubmit}
        className="space-y-4 p-4 text-sm text-[var(--text-primary)]"
        noValidate
      >
        <dl className="grid gap-x-4 gap-y-2 border-b border-[var(--border-subtle)] pb-3 sm:grid-cols-2">
          <div>
            <dt className="text-xs text-[var(--text-muted)]">Tệp nguồn</dt>
            <dd className="font-mono break-all font-medium">{detail.file_name}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--text-muted)]">Phiên bản</dt>
            <dd className="tabular-nums font-medium">Phiên bản {detail.revision}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-xs text-[var(--text-muted)]">Phạm vi dữ liệu</dt>
            <dd className="tabular-nums">
              {detail.total_rows} dòng tổng · {detail.valid_rows} hợp lệ · {detail.warning_rows}{' '}
              cảnh báo
            </dd>
          </div>
        </dl>
        <div className="space-y-2 text-[var(--text-secondary)]">
          <p>
            Toàn bộ các dòng {label} trong phiên bản này sẽ được tạo mới hoặc cập nhật trong một
            giao dịch duy nhất. Nếu một dòng hoặc {label} mặc định bị thay thế nằm ngoài phạm vi
            được cấp, hoặc dữ liệu vi phạm quy tắc mặc định, toàn bộ phiên bản sẽ bị từ chối và chưa
            có {label} nào thay đổi.
          </p>
          {detail.warning_rows > 0 && (
            <p className="rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] p-3 text-[var(--text-primary)]">
              Tệp có <span className="tabular-nums font-semibold">{detail.warning_rows}</span> dòng
              cảnh báo không chặn; các dòng này vẫn sẽ được áp dụng theo dữ liệu đã chuẩn hoá.
            </p>
          )}
          {hasPriorPromoted && (
            <p>
              Phiên bản đã áp dụng trước đó sẽ được chuyển sang trạng thái{' '}
              <span className="font-semibold text-[var(--text-primary)]">Đã thay thế</span>.
            </p>
          )}
        </div>
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            data-testid="promote-confirm-checkbox"
            className="mt-1 h-4 w-4 shrink-0"
            checked={alreadyConfirmed || checked}
            disabled={busy || alreadyConfirmed}
            onChange={(event) => {
              setChecked(event.target.checked);
              if (event.target.checked) setMissingCheck(false);
            }}
          />
          <span>
            Tôi đã kiểm tra kết quả từng dòng và xác nhận áp dụng phiên bản {detail.revision} vào
            danh sách {label} của cửa hàng.
          </span>
        </label>
        {missingCheck && !alreadyConfirmed && (
          <p
            role="alert"
            data-testid="promote-confirm-required"
            className="text-[var(--status-risk-text)]"
          >
            Hãy đánh dấu xác nhận trước khi áp dụng phiên bản này.
          </p>
        )}
        {isConflict && copy && (
          <div
            role="alert"
            data-testid="import-promote-conflict"
            className="space-y-1 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-3"
          >
            <p className="font-semibold">{copy.title}</p>
            <p>{copy.detail}</p>
            {activeError.correlationId && (
              <p className="text-xs text-[var(--text-secondary)]">
                Mã tra cứu: <span className="font-mono">{activeError.correlationId}</span>
              </p>
            )}
          </div>
        )}
        {isUncertain && copy && (
          <div
            role="alert"
            data-testid="import-promote-uncertain"
            className="space-y-2 rounded-lg border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] p-3"
          >
            <p className="font-semibold">{copy.title}</p>
            <p>{copy.detail}</p>
            {activeError.correlationId && (
              <p className="text-xs text-[var(--text-secondary)]">
                Mã tra cứu: <span className="font-mono">{activeError.correlationId}</span>
              </p>
            )}
            {reconcileFeedback?.kind === 'still_staged' && (
              <p
                role="status"
                data-testid="import-promote-reconcile-status"
                className="text-xs font-medium text-[var(--text-primary)]"
              >
                Đã kiểm tra lại máy chủ: phiên bản vẫn ở trạng thái Sẵn sàng áp dụng, chưa có{' '}
                {label} nào thay đổi. Bạn có thể bấm &quot;Thử lại áp dụng&quot;.
              </p>
            )}
            {reconcileFeedback?.kind === 'error' && (
              <p
                role="alert"
                data-testid="import-promote-reconcile-error"
                className="text-xs text-[var(--status-risk-text)]"
              >
                Chưa kiểm tra được trạng thái mới nhất từ máy chủ
                {reconcileFeedback.error?.status ? ` (HTTP ${reconcileFeedback.error.status})` : ''}
                .
                {reconcileFeedback.error?.correlationId && (
                  <>
                    {' '}
                    Mã tra cứu:{' '}
                    <span className="font-mono">{reconcileFeedback.error.correlationId}</span>
                  </>
                )}
              </p>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <button
            type="button"
            data-testid="promote-confirm-cancel"
            className={`btn-secondary ${FOCUS_RING}`}
            disabled={busy}
            onClick={onClose}
          >
            Đóng
          </button>
          {isUncertain && (
            <button
              type="button"
              data-testid="import-promote-reconcile"
              className={`btn-secondary ${FOCUS_RING}`}
              disabled={busy}
              onClick={onReconcile}
            >
              {reconciling ? 'Đang kiểm tra…' : 'Kiểm tra lại trạng thái'}
            </button>
          )}
          <button
            type="submit"
            data-testid="promote-confirm-submit"
            className={`btn-primary ${FOCUS_RING}`}
            disabled={busy || retryBlocked}
          >
            {pending
              ? 'Đang áp dụng…'
              : alreadyConfirmed
                ? 'Thử lại áp dụng'
                : 'Áp dụng phiên bản này'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
