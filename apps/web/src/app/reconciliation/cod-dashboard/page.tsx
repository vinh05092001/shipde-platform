'use client';

import React from 'react';
import { CodDashboardView } from '@/features/cod-dashboard/CodDashboardView';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

/** FEAT-DASH-04 Slice B: the Batch/COD dashboard (D9). */
export default function CodDashboardPage() {
  return (
    <SessionScreen
      title="Bảng điều khiển COD theo bảng kê"
      intro="COD dự kiến so với số hãng báo, theo hãng và theo bảng kê. Tiền về ngân hàng được theo dõi riêng: số hãng báo chưa phải tiền đã nhận."
    >
      {(token, onSessionInvalid) => (
        <CodDashboardView key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
