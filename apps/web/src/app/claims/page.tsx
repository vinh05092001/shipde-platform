'use client';

import { FileText } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { ClaimQueue } from '@/features/claim-queue/ClaimQueue';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

export default function ClaimsPage() {
  const { merchant } = useAuth();
  return (
    <SessionScreen
      title="Khiếu nại"
      intro="Theo dõi trạng thái, hạn nộp và số tiền hãng chấp nhận cho từng vận đơn."
      headerIcon={FileText}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <ClaimQueue
          key={JSON.stringify([token, merchant?.id])}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
