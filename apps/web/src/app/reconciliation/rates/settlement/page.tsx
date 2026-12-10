'use client';

import React, { useCallback, useState } from 'react';
import { CalendarRange } from 'lucide-react';
import { RatesTabs } from '@/components/rates/RatesTabs';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { SettlementPolicyList } from '@/features/settlement-policies/SettlementPolicyList';

export default function SettlementPoliciesPage() {
  const { token, isHydrating, logout } = useAuth();
  // The list unmounts once logout drops the token, so the 401 correlation id lives here.
  const [sessionCorrelation, setSessionCorrelation] = useState<string | null>(null);
  const onSessionInvalid = useCallback(
    (correlationId: string) => {
      setSessionCorrelation(correlationId);
      logout();
    },
    [logout]
  );
  if (isHydrating) return null;
  return (
    <main className="console-page space-y-4">
      <PageHeader
        icon={CalendarRange}
        title="Chính sách đối soát"
        description="Các phiên bản lịch đối soát COD theo tài khoản hãng. Chỉ phiên bản đã duyệt mới dùng để dự tính mốc đối soát."
      />
      <RatesTabs current="settlement" />
      {token ? (
        <SettlementPolicyList key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId disclosure value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}
