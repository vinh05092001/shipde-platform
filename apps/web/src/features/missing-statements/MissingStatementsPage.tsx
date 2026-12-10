'use client';

import React, { useCallback } from 'react';
import { ClipboardList } from 'lucide-react';
import { SignInPanel } from '@/components/notifications/StatePanels';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { storedSessionToken } from '@/features/branch-activity/api';
import { MissingStatementsPanel } from './MissingStatementsPanel';

/** `/reconciliation/missing-statements` (SCR-AUD-01 six missing states, FEAT-MIS-01 Slice B). */
export function MissingStatementsPage() {
  const { token, isHydrating, logout } = useAuth();
  // D17: a 401 signs out only if it answered the session still stored; a stale tab's 401 must
  // not end a newer sign-in.
  const onExpired = useCallback(() => {
    if (token && storedSessionToken() === token) logout();
  }, [token, logout]);
  if (isHydrating) return null;
  return (
    <main className="console-page console-stack px-4! md:px-6!">
      <PageHeader
        icon={ClipboardList}
        title="Vận đơn đã giao chưa có trên bảng kê"
        description="Theo dõi hạn chuyển COD của các vận đơn hãng chưa báo trên bảng kê đã khớp."
      />
      {token ? (
        // Remounted per session, so no row of one session is shown in another.
        <MissingStatementsPanel key={token} token={token} onExpired={onExpired} />
      ) : (
        <SignInPanel />
      )}
    </main>
  );
}
