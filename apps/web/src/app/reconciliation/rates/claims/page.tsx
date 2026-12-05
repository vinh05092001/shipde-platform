'use client';

import React, { useCallback, useState } from 'react';
import { RatesTabs } from '@/components/rates/RatesTabs';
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
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Chính sách khiếu nại</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Các phiên bản hạn khiếu nại theo hãng và loại khiếu nại. Chỉ phiên bản đã duyệt mới dùng
          để tính hạn.
        </p>
      </header>
      <RatesTabs current="claims" />
      {token ? (
        <ClaimPolicyList key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}
