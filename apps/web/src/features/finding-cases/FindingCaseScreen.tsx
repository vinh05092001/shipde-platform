'use client';

import React, { useCallback, useState } from 'react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { FindingCasePanel } from './FindingCasePanel';

/** SCR-CASE-01 for one reconciliation finding (FEAT-CAS-01 Slice B, D9). */
export function FindingCaseScreen({ findingId }: { findingId: string }) {
  const { token, isHydrating, logout } = useAuth();
  // The panel unmounts once logout drops the token, so the 401 lookup code lives here (D11).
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
    <main className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Hồ sơ phát hiện đối soát</h1>
        <p className="mt-1 font-mono text-sm break-all text-(--text-secondary)">{findingId}</p>
      </header>
      {token ? (
        <FindingCasePanel
          key={`${token}:${findingId}`}
          token={token}
          findingId={findingId}
          onSessionInvalid={onSessionInvalid}
        />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}
