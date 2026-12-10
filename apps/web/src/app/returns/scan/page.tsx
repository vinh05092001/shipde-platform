'use client';

import React from 'react';
import { PermissionGate } from '@/components/shell/PermissionGate';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ReturnScanPanel } from '@/features/return-scans/ReturnScanPanel';

/** POST /api/v1/returns/scans needs shipment:receive_return; other roles get the denied state. */
export default function ReturnScanPage() {
  return (
    <PermissionGate
      title="Quét hàng hoàn"
      permission="shipment:receive_return"
      message="Bạn không có quyền quét nhập hàng hoàn. Liên hệ chủ shop để được cấp quyền."
    >
      <SessionScreen title="Quét hàng hoàn">
        {(token, onSessionInvalid) => (
          <ReturnScanPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
        )}
      </SessionScreen>
    </PermissionGate>
  );
}
