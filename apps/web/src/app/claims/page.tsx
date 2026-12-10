'use client';

import { FileText } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { ClaimQueue } from '@/features/claim-queue/ClaimQueue';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

export default function ClaimsPage() {
  const { merchant } = useAuth();
  return (
    <SessionScreen
      title="Hàng đợi khiếu nại"
      intro="So sánh thời hạn, người phụ trách và số tiền ngay trên một bảng."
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
