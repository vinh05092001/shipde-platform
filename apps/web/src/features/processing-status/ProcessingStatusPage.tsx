'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { storedSessionToken } from '@/features/branch-activity/api';
import { ProcessingStatusPanel } from './ProcessingStatusPanel';

/** D16: a 401 ends the session only when it answered the token still stored. */
export const answeredStoredSession = (token: string | null, stored: string | null) =>
  token !== null && token === stored;

/** `/reconciliation/imports/{id}/processing-statuses` (SCR-IMPORT-01, FEAT-MAT-04 Slice B1, D16). */
export function ProcessingStatusPage({ importId }: { importId: string }) {
  const { token, isHydrating, logout } = useAuth();
  // AuthContext hands out a new logout each render; a stable callback keeps the list from refetching.
  const logoutRef = useRef(logout);
  useEffect(() => {
    logoutRef.current = logout;
  });
  // D16: a 401 signs out only if it answered the session still stored; a stale tab's 401 must not
  // end a newer sign-in, and keeps the page with the fixed expired text.
  const onExpired = useCallback(() => {
    if (answeredStoredSession(token, storedSessionToken())) logoutRef.current();
  }, [token]);
  if (isHydrating) return null;
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Trạng thái xử lý của bảng kê hãng</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          Bảng kê: <span className="font-mono break-all">{importId}</span>
        </p>
      </div>
      {token ? (
        // Remounted per session, so no page of one session is shown in another.
        <ProcessingStatusPanel
          key={token}
          importId={importId}
          token={token}
          onExpired={onExpired}
        />
      ) : (
        <SignInPanel />
      )}
    </div>
  );
}
