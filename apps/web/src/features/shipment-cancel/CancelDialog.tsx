'use client';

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
import type { CancelReason } from './cancel-api';
import { REASON_LABEL } from './labels';

/**
 * D12: the confirmation sheet. A modal dialog (focus kept inside, Escape closes) naming the
 * reason; only "Xác nhận hủy" sends the cancel.
 */
export function CancelDialog(props: {
  reason: CancelReason;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { reason, onConfirm, onClose } = props;
  return (
    <DecisionDialog data-testid="cancel-dialog" onCancel={onClose}>
      <DialogHeader>
        <DialogTitle>Xác nhận hủy vận đơn</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <DialogDescription asChild>
          <div className="space-y-2">
            <p>
              Lý do: <strong data-testid="cancel-dialog-reason">{REASON_LABEL[reason]}</strong>
            </p>
            <p>
              Ship Dễ gửi lệnh hủy tới hãng vận chuyển. Vận đơn chỉ chuyển sang Đã hủy khi hãng xác
              nhận.
            </p>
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
