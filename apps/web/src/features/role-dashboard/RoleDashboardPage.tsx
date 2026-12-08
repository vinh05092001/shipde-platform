'use client';

import React, { useCallback } from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { storedSessionToken } from '@/features/branch-activity/api';
import { answeredStoredSession } from '@/features/carrier-performance/useCarrierPerformance';
import { RoleDashboardPanel } from './RoleDashboardPanel';

/** SCR-DASH-01 `/dashboard` — Role dashboard (FEAT-DASH-01 Slice B). */
export function RoleDashboardPage() {
  const { token, isHydrating, logout } = useAuth();

  // D15: sign out on 401 only when the rejected request answered the currently stored session
  // token; a slow 401 from an older tab must never clear a newer sign-in.
  const onExpired = useCallback(() => {
    if (answeredStoredSession(token, storedSessionToken())) logout();
  }, [token, logout]);

  if (isHydrating) return null;

  return (
    <main className="mx-auto max-w-7xl space-y-4 px-4 py-5 sm:px-6 sm:py-6">
      {token ? (
        // Remounted on token change so another session or tenant never sees prior counts.
        // The panel owns the header row so it can carry filters, updated-at and refresh.
        <RoleDashboardPanel key={token} token={token} onExpired={onExpired} />
      ) : (
        <>
          <PageHeader title="Tổng quan" />
          <SignInPanel />
        </>
      )}
    </main>
  );
}
