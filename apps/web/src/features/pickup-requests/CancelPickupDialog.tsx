'use client';

import type { PickupRequest } from '@shipde/contracts';
import React from 'react';
import { Button } from '@/components/ui/button';
import {
  DecisionDialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SHIFT_LABEL } from '../pickup-handover/labels';

/** D14: modal confirmation (focus kept inside, Escape closes); only "Xác nhận hủy" cancels. */
export function CancelPickupDialog(props: {
  request: PickupRequest;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { request, onConfirm, onClose } = props;
  return (
    <DecisionDialog data-testid="pickup-cancel-dialog" onCancel={onClose}>
      <DialogHeader>
        <DialogTitle>Hủy yêu cầu lấy hàng?</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <DialogDescription asChild>
          <div className="space-y-2">
            <p>
              Ngày {request.pickup_date} · {SHIFT_LABEL[request.shift]} ·{' '}
              {request.shipment_ids.length} kiện.
            </p>
            <p>Các kiện sẽ rời yêu cầu này và có thể đặt vào một yêu cầu lấy hàng khác.</p>
          </div>
        </DialogDescription>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onClose}>
          Quay lại
        </Button>
        <Button type="button" variant="destructive-solid" onClick={onConfirm}>
          Xác nhận hủy
        </Button>
      </DialogFooter>
    </DecisionDialog>
  );
}
