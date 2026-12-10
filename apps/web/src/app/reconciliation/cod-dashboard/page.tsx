'use client';

import React from 'react';
import { WalletCards } from 'lucide-react';
import { CodDashboardView } from '@/features/cod-dashboard/CodDashboardView';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

/** FEAT-DASH-04 Slice B: the Batch/COD dashboard (D9). */
export default function CodDashboardPage() {
  return (
    <SessionScreen
      title="Bảng điều khiển COD theo bảng kê"
      intro="So sánh COD dự kiến, số hãng báo và tiền về theo chứng từ ngân hàng."
      headerIcon={WalletCards}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <CodDashboardView key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
