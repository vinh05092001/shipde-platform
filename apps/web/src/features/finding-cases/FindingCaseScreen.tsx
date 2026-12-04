'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { FindingCasePanel } from './FindingCasePanel';
import {
  discardOtherSessionCode,
  handOffSessionCode,
  peekSessionCode,
  takeSessionCode,
} from './session-handoff';

/** Sign-in with the ended session's 401 lookup code, taken once across AppShell's remount (D11). */
function SignedOutFinding({ findingId }: { findingId: string }) {
  // Peek during render (StrictMode may repeat it); take the code once mounted.
  const [correlationId] = useState(() => peekSessionCode(findingId));
  useEffect(() => {
    takeSessionCode(findingId);
  }, [findingId]);
  return (
    <div className="space-y-2" data-testid="signed-out">
      <SignInPanel />
      <CorrelationId value={correlationId} />
    </div>
  );
}

/** SCR-CASE-01 for one reconciliation finding (FEAT-CAS-01 Slice B, D9). */
export function FindingCaseScreen({ findingId }: { findingId: string }) {
  const { token, isHydrating, logout } = useAuth();
  useEffect(() => {
    if (token) discardOtherSessionCode(token);
  }, [token]);
  // Logout makes AppShell remount this whole screen, so the code crosses in the handoff (D11).
  const onSessionInvalid = useCallback(
    (correlationId: string) => {
      if (token) handOffSessionCode(findingId, token, correlationId);
      logout();
    },
    [findingId, token, logout]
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
        <SignedOutFinding key={findingId} findingId={findingId} />
      )}
    </main>
  );
}
