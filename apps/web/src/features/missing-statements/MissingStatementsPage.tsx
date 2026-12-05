'use client';

import React, { useCallback } from 'react';
import { SignInPanel } from '@/components/notifications/StatePanels';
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
    <div className="mx-auto max-w-7xl space-y-4">
      <header>
        <h1 className="text-2xl font-bold">Vận đơn đã giao chưa có trên bảng kê</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Vận đơn đã giao mà hãng chưa báo trên bảng kê đã khớp, chia theo sáu trạng thái. Chỉ trạng
          thái quá hạn là cảnh báo; các trạng thái khác là tiền chưa tới hạn chuyển.
        </p>
      </header>
      {token ? (
        // Remounted per session, so no row of one session is shown in another.
        <MissingStatementsPanel key={token} token={token} onExpired={onExpired} />
      ) : (
        <SignInPanel />
      )}
    </div>
  );
}
