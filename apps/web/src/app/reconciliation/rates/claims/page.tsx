'use client';

import React, { useCallback, useState } from 'react';
import { RatesTabs } from '@/components/rates/RatesTabs';
import { ScrollText } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { ClaimPolicyList } from '@/features/claim-policies/ClaimPolicyList';

export default function ClaimPoliciesPage() {
  const { token, isHydrating, logout } = useAuth();
  // The list unmounts once logout drops the token, so the 401 correlation id lives here (D13).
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
    <main className="console-page console-stack">
      <PageHeader
        title="Chính sách khiếu nại"
        icon={ScrollText}
        description="Các phiên bản hạn khiếu nại theo hãng và loại khiếu nại. Chỉ phiên bản đã duyệt mới dùng để tính hạn."
      />
      <RatesTabs current="claims" />
      {token ? (
        <ClaimPolicyList key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId disclosure value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}
