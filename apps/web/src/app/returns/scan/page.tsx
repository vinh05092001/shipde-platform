'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ReturnScanPanel } from '@/features/return-scans/ReturnScanPanel';

export default function ReturnScanPage() {
  return (
    <SessionScreen
      title="Quét nhập hàng hoàn"
      intro="Quét mã vận đơn hàng hoàn để tạo phiếu nhận duy nhất, ngăn quét trùng và chuyển sang kiểm tra tình trạng."
    >
      {(token, onSessionInvalid) => (
        <ReturnScanPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
