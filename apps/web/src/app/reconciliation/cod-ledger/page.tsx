'use client';

import React, { useCallback, useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { CodLedgerList } from '@/features/cod-ledger/CodLedgerList';
import {
  type LedgerSession,
  noteAuthToken,
  reportSessionEnd,
  useSessionEnd,
} from '@/features/cod-ledger/session-end';

export default function CodLedgerPage() {
  const { token, isHydrating, logout } = useAuth();
  // Kept in module memory: signing out makes AppShell remount this page, which would reset any
  // page state and lose the 401's correlation id (D14).
  const ended = useSessionEnd(token);
  // AuthProvider already announces every token change; this repeat is a no-op fallback.
  useEffect(() => noteAuthToken(token), [token]);
  const onSessionInvalid = useCallback(
    (session: LedgerSession, correlationId: string | null) =>
      reportSessionEnd(session, correlationId, logout),
    [logout]
  );
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold">Sổ COD theo vận đơn</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">
          COD dự kiến của từng vận đơn đã giao so với số hãng báo trên bảng kê đã khớp chính xác.
          Khớp báo cáo hãng chưa có nghĩa là tiền đã về ngân hàng.
        </p>
      </header>
      {ended?.stale ? (
        <section
          role="alert"
          data-testid="state-stale-session"
          className="modern-card space-y-3 p-6"
        >
          <h2 className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Phiên đăng nhập đã thay đổi
          </h2>
          <p className="text-sm text-(--text-secondary)">
            Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.
          </p>
          <CorrelationId value={ended.correlationId} />
          <button type="button" className="btn-secondary" onClick={() => window.location.reload()}>
            Tải lại trang
          </button>
        </section>
      ) : token ? (
        <CodLedgerList key={token} token={token} onSessionInvalid={onSessionInvalid} />
      ) : (
        <div className="space-y-2" data-testid="signed-out">
          {/* logout() already ran at the 401 status line; calling it again here could sign out a
              newer session another tab stored since. */}
          <SignInPanel />
          <CorrelationId value={ended?.correlationId ?? null} />
        </div>
      )}
    </main>
  );
}
