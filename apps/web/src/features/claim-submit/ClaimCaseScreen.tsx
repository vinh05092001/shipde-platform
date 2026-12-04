'use client';

import React, { useCallback, useState } from 'react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { ClaimTrackingPanel } from '../claim-tracking/ClaimTrackingPanel';
import { ClaimSubmitPanel } from './ClaimSubmitPanel';

/**
 * SCR-CASE-01 for one claim (FEAT-CLM-03 Slice B, D9): the submission section and the carrier
 * tracking section (FEAT-CLM-04 Slice B1, D14). Deadline and evidence wait for their read APIs.
 */
export function ClaimCaseScreen({ claimId }: { claimId: string }) {
  const { token, isHydrating, logout } = useAuth();
  // The panel unmounts once logout drops the token, so the 401 lookup code lives here (D13).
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
        <h1 className="text-2xl font-bold">Khiếu nại</h1>
        <p className="mt-1 font-mono text-sm break-all text-(--text-secondary)">{claimId}</p>
      </header>
      {token ? (
        <>
          <ClaimSubmitPanel
            key={`${token}:${claimId}`}
            token={token}
            claimId={claimId}
            onSessionInvalid={onSessionInvalid}
          />
          <ClaimTrackingPanel
            key={`tracking:${token}:${claimId}`}
            token={token}
            claimId={claimId}
            onSessionInvalid={onSessionInvalid}
          />
        </>
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          <SignInPanel />
          <CorrelationId value={sessionCorrelation} />
        </div>
      )}
    </main>
  );
}
