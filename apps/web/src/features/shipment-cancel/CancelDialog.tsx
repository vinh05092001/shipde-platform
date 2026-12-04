'use client';

import React, { useEffect, useRef } from 'react';
import type { CancelReason } from './cancel-api';
import { REASON_LABEL } from './labels';

/**
 * D12: the confirmation sheet. A modal `<dialog>` (focus kept inside, Escape closes) naming the
 * reason; only "Xác nhận hủy" sends the cancel.
 */
export function CancelDialog(props: {
  reason: CancelReason;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { reason, onConfirm, onClose } = props;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="cancel-dialog-title"
      aria-describedby="cancel-dialog-detail"
      data-testid="cancel-dialog"
      onClose={onClose}
      className="modern-card m-auto max-w-md space-y-4 p-6 backdrop:bg-black/40"
    >
      <h2 id="cancel-dialog-title" className="text-base font-semibold text-(--text-primary)">
        Xác nhận hủy vận đơn
      </h2>
      <div id="cancel-dialog-detail" className="space-y-2 text-sm text-(--text-secondary)">
        <p>
          Lý do: <strong data-testid="cancel-dialog-reason">{REASON_LABEL[reason]}</strong>
        </p>
        <p>
          Ship Dễ gửi lệnh hủy tới hãng vận chuyển. Vận đơn chỉ chuyển sang Đã hủy khi hãng xác
          nhận.
        </p>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={() => ref.current?.close()}>
          Quay lại
        </button>
        <button type="button" className="btn-primary" onClick={onConfirm}>
          Xác nhận hủy
        </button>
      </div>
    </dialog>
  );
}
