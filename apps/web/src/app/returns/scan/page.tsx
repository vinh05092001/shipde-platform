'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ReturnScanPanel } from '@/features/return-scans/ReturnScanPanel';

export default function ReturnScanPage() {
  return (
    <SessionScreen title="Quét hàng hoàn">
      {(token, onSessionInvalid) => (
        <ReturnScanPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
