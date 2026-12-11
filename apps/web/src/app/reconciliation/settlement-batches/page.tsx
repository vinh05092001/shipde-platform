'use client';

import React from 'react';
import { Layers } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { SettlementBatchesWithRecorder } from '@/features/settlement-batches/BatchRecorder';

/** SCR-BATCH-01 Batch and bank (FEAT-BAT-01 Slice B, D21; FEAT-BAT-02 Slice B record actions). */
export default function SettlementBatchesPage() {
  const { token, isHydrating, logout } = useAuth();
  if (isHydrating) return null;
  return (
    <main className="console-page console-stack">
      <PageHeader
        title="Lô đối soát hãng"
        icon={Layers}
        description="Chọn một kỳ để xem số tiền hãng báo, tình trạng chuyển tiền, tình trạng ngân hàng và vận đơn trong từng lô."
      />
      {token ? (
        <SettlementBatchesWithRecorder
          key={token}
          token={token}
          onSession={logout}
          enableConclusions
        />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}
