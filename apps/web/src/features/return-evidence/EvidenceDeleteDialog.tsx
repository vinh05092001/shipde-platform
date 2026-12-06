'use client';

import React from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { Sheet } from '@/components/ui/sheet';
import type { ReturnEvidenceItem } from './evidence-read-api';

export interface DeleteConfirmationTarget {
  mode: 'single' | 'bulk';
  items: ReturnEvidenceItem[];
}

/** Accessible confirmation dialog for single DELETE /attachments/{id} and POST /attachments/bulk-delete. */
export function EvidenceDeleteDialog({
  target,
  scope = 'return',
  deleting,
  onConfirm,
  onCancel,
}: {
  target: DeleteConfirmationTarget;
  scope?: 'return' | 'claim';
  deleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const count = target.items.length;
  const isSingle = target.mode === 'single';
  const title = isSingle ? 'Xác nhận xóa 1 tệp bằng chứng' : `Xác nhận xóa ${count} tệp bằng chứng`;
  const singleScope =
    scope === 'claim' ? 'Xóa 1 tệp đính kèm khiếu nại' : 'Xóa 1 tệp bằng chứng hàng hoàn';

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open && !deleting) onCancel();
      }}
      title={title}
      variant="command"
    >
      <div
        data-testid="evidence-delete-dialog"
        className="space-y-4 p-4 text-sm text-(--text-primary)"
      >
        <dl className="grid gap-3 border-b border-(--border-subtle) pb-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-0.5">
            <dt className="text-xs font-semibold text-(--text-secondary)">Phạm vi thao tác</dt>
            <dd className="font-medium text-(--text-primary)">
              {isSingle ? singleScope : 'Xóa hàng loạt trên trang hiện tại'}
            </dd>
          </div>
          <div className="min-w-0 space-y-0.5">
            <dt className="text-xs font-semibold text-(--text-secondary)">Số lượng tệp sẽ xóa</dt>
            <dd
              data-testid="evidence-delete-dialog-count"
              className="font-semibold tabular-nums text-(--status-risk-text)"
            >
              {count} tệp
            </dd>
          </div>
        </dl>

        <div className="flex items-start gap-2 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-(--text-primary)">
          <AlertTriangle
            aria-hidden="true"
            className="mt-0.5 h-4 w-4 shrink-0 text-(--status-warn-text)"
          />
          <p className="min-w-0">
            {isSingle
              ? 'Tệp bằng chứng sẽ bị xóa vĩnh viễn khỏi kho lưu trữ riêng tư và ghi nhận nhật ký xóa. Không thể hoàn tác sau khi xác nhận.'
              : 'Mỗi tệp đã chọn sẽ được kiểm tra quyền và phạm vi độc lập trước khi xóa vĩnh viễn khỏi kho lưu trữ riêng tư và ghi nhận nhật ký xóa. Nếu có tệp thất bại, hệ thống sẽ báo kết quả từng tệp.'}
          </p>
        </div>

        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-(--text-secondary)">
            Danh sách tệp dự kiến xóa (<span className="tabular-nums">{count}</span>)
          </p>
          <ul
            data-testid="evidence-delete-dialog-list"
            className="max-h-48 divide-y divide-(--border-subtle) overflow-y-auto rounded-lg border border-(--border-subtle) bg-(--bg-subtle)"
          >
            {target.items.map((item) => (
              <li key={item.id} className="space-y-0.5 px-3 py-2">
                <p className="break-all font-medium text-(--text-primary)">{item.fileName}</p>
                <p className="break-all text-xs text-(--text-secondary)">
                  Hồ sơ: <code className="font-mono">{item.entityId ?? '—'}</code>
                </p>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-(--border-subtle) pt-3">
          <button
            type="button"
            className="btn-secondary"
            data-testid="evidence-delete-cancel"
            disabled={deleting}
            onClick={onCancel}
          >
            Hủy
          </button>
          <button
            type="button"
            className="btn-danger disabled:cursor-not-allowed disabled:opacity-50"
            data-testid="evidence-delete-confirm"
            disabled={deleting}
            onClick={onConfirm}
          >
            <Trash2 aria-hidden="true" className="h-4 w-4" />
            <span>{deleting ? 'Đang xóa…' : `Xác nhận xóa (${count} tệp)`}</span>
          </button>
        </div>
      </div>
    </Sheet>
  );
}
