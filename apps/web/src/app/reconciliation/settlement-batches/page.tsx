'use client';

import React from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { SettlementBatchesWithRecorder } from '@/features/settlement-batches/BatchRecorder';

/** SCR-BATCH-01 Batch and bank (FEAT-BAT-01 Slice B, D21; FEAT-BAT-02 Slice B record actions). */
export default function SettlementBatchesPage() {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold">Lô đối soát hãng</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Chọn một kỳ để xem từng lô hãng chuyển: số tiền hãng báo, trạng thái hãng chuyển tiền và
          trạng thái ngân hàng (độc lập nhau), cùng vận đơn trong lô.
        </p>
      </div>
      {token ? (
        <SettlementBatchesWithRecorder key={token} token={token} onSession={logout} />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}
