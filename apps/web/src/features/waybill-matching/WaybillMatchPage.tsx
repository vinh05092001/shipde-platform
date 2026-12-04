'use client';

import React, { useCallback } from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { storedSessionToken } from '@/features/branch-activity/api';
import { StatementMatchPanel } from './StatementMatchPanel';

/** `/reconciliation/imports/{id}/waybill-matches` (SCR-IMPORT-01, FEAT-MAT-01 Slice B, D14). */
export function WaybillMatchPage({ importId }: { importId: string }) {
  const { token, isHydrating, logout } = useAuth();
  // D18: a 401 signs out only if it answered the session still stored; a stale tab's 401 must
  // not end a newer sign-in.
  const onExpired = useCallback(() => {
    if (token && storedSessionToken() === token) logout();
  }, [token, logout]);
  if (isHydrating) return null;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <header>
        <h1 className="text-2xl font-bold">Khớp vận đơn của bảng kê hãng</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Bảng kê: <span className="font-mono break-all">{importId}</span>
        </p>
      </header>
      {token ? (
        // Remounted per session, so no result of one session is shown in another.
        <StatementMatchPanel key={token} importId={importId} token={token} onExpired={onExpired} />
      ) : (
        <SignInPanel />
      )}
    </div>
  );
}
