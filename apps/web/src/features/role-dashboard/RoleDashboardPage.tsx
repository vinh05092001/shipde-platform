'use client';

import React, { useCallback } from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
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
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold text-(--text-primary)">Tổng quan theo vai trò</h1>
        <p className="text-sm text-(--text-secondary)">
          Số liệu công việc hôm nay theo đúng quyền và phạm vi chi nhánh, kho hàng bạn được phân
          quyền.
        </p>
      </header>
      {token ? (
        // Remounted on token change so another session or tenant never sees prior counts.
        <RoleDashboardPanel key={token} token={token} onExpired={onExpired} />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}
