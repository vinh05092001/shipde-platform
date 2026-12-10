'use client';

import React, { useEffect, useRef } from 'react';

/**
 * D10: the confirmation sheet. A modal `<dialog>` (focus kept inside, Escape closes) naming the
 * handed-over and missing counts; only "Xác nhận bàn giao" records the handover.
 */
export function HandoverDialog(props: {
  handed: number;
  missing: number;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { handed, missing, onConfirm, onClose } = props;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="handover-dialog-title"
      aria-describedby="handover-dialog-detail"
      data-testid="handover-dialog"
      onClose={onClose}
      className="modern-card m-auto w-11/12 max-w-md space-y-4 p-6 backdrop:bg-(--text-primary)/40"
    >
      <h2 id="handover-dialog-title" className="text-base font-semibold text-(--text-primary)">
        Xác nhận bàn giao cho tài xế
      </h2>
      <div id="handover-dialog-detail" className="space-y-2 text-sm text-(--text-secondary)">
        <p data-testid="handover-dialog-counts">
          Giao cho tài xế: <strong>{handed}</strong> kiện. Không giao: <strong>{missing}</strong>{' '}
          kiện.
        </p>
        {missing > 0 && (
          <p>Các kiện không giao sẽ rời yêu cầu lấy hàng này để đặt lại ở yêu cầu khác.</p>
        )}
        <p>Mỗi yêu cầu lấy hàng chỉ ghi nhận bàn giao một lần.</p>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={() => ref.current?.close()}>
          Quay lại
        </button>
        <button type="button" className="btn-primary" onClick={onConfirm}>
          Xác nhận bàn giao
        </button>
      </div>
    </dialog>
  );
}
