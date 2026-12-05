'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ReturnConditionPanel } from './ReturnConditionPanel';

export function ReturnConditionScreen({ receiptId }: { receiptId: string }) {
  return (
    <SessionScreen
      title="Biên bản kiểm tra tình trạng kiện hoàn"
      intro="Ghi nhận tình trạng bao bì, niêm phong, hàng hóa, số lượng và hư hại cho phiếu nhận hàng hoàn."
    >
      {(token, onSessionInvalid) => (
        <ReturnConditionPanel
          key={`${token}:${receiptId}`}
          receiptId={receiptId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
