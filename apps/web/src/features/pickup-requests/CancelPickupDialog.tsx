'use client';

import type { PickupRequest } from '@shipde/contracts';
import React, { useEffect, useRef } from 'react';
import { SHIFT_LABEL } from '../pickup-handover/labels';

/** D14: modal confirmation (focus kept inside, Escape closes); only "Xác nhận hủy" cancels. */
export function CancelPickupDialog(props: {
  request: PickupRequest;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { request, onConfirm, onClose } = props;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="pickup-cancel-title"
      aria-describedby="pickup-cancel-detail"
      data-testid="pickup-cancel-dialog"
      onClose={onClose}
      className="modern-card m-auto max-w-md space-y-4 p-6 backdrop:bg-black/40"
    >
      <h2 id="pickup-cancel-title" className="text-base font-semibold text-(--text-primary)">
        Hủy yêu cầu lấy hàng?
      </h2>
      <div id="pickup-cancel-detail" className="space-y-2 text-sm text-(--text-secondary)">
        <p>
          Ngày {request.pickup_date} · {SHIFT_LABEL[request.shift]} · {request.shipment_ids.length}{' '}
          kiện.
        </p>
        <p>Các kiện sẽ rời yêu cầu này và có thể đặt vào một yêu cầu lấy hàng khác.</p>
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
