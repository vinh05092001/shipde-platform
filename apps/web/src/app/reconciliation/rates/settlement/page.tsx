'use client';

import React, { useCallback, useState } from 'react';
import { RatesTabs } from '@/components/rates/RatesTabs';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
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
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Chính sách đối soát</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Các phiên bản lịch đối soát COD theo tài khoản hãng. Chỉ phiên bản đã duyệt mới dùng để dự
          tính mốc đối soát.
        </p>
      </header>
      <RatesTabs current="settlement" />
      {token ? (
        <SettlementPolicyList key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}
