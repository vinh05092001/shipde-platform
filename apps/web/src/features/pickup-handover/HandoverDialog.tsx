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

/**
 * D10: the confirmation sheet. A modal dialog (focus kept inside, Escape closes) naming the
 * handed-over and missing counts; only "Xác nhận bàn giao" records the handover.
 */
export function HandoverDialog(props: {
  handed: number;
  missing: number;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { handed, missing, onConfirm, onClose } = props;
  return (
    <DecisionDialog data-testid="handover-dialog" onCancel={onClose}>
      <DialogHeader>
        <DialogTitle>Xác nhận bàn giao cho tài xế</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <DialogDescription asChild>
          <div className="space-y-2">
            <p data-testid="handover-dialog-counts">
              Giao cho tài xế: <strong>{handed}</strong> kiện. Không giao:{' '}
              <strong>{missing}</strong> kiện.
            </p>
            {missing > 0 && (
              <p>Các kiện không giao sẽ rời yêu cầu lấy hàng này để đặt lại ở yêu cầu khác.</p>
            )}
            <p>Mỗi yêu cầu lấy hàng chỉ ghi nhận bàn giao một lần.</p>
          </div>
        </DialogDescription>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onClose}>
          Quay lại
        </Button>
        <Button type="button" onClick={onConfirm}>
          Xác nhận bàn giao
        </Button>
      </DialogFooter>
    </DecisionDialog>
  );
}
