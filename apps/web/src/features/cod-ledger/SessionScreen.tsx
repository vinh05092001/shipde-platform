'use client';

import React, { useCallback, useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';
import { CorrelationId, SignInPanel } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { type LedgerSession, noteAuthToken, reportSessionEnd, useSessionEnd } from './session-end';

export type SessionInvalid = (session: LedgerSession, correlationId: string | null) => void;

/**
 * The page frame shared by the COD ledger and the FEAT-DASH-04 dashboard: title, the stale-tab
 * notice, the signed-out panel with the 401's correlation id, and otherwise `children` for the
 * signed-in token (FEAT-COD-01 D14).
 */
export function SessionScreen({
  title,
  intro,
  compact,
  navigation,
  children,
}: {
  title: string;
  intro?: string;
  compact?: boolean;
  navigation?: React.ReactNode;
  children: (token: string, onSessionInvalid: SessionInvalid) => React.ReactNode;
}) {
  const { token, isHydrating, logout } = useAuth();
  // Kept in module memory: signing out makes AppShell remount this page, which would reset any
  // page state and lose the 401's correlation id (D14).
  const ended = useSessionEnd(token);
  // AuthProvider already announces every token change; this repeat is a no-op fallback.
  useEffect(() => noteAuthToken(token), [token]);
  const onSessionInvalid = useCallback<SessionInvalid>(
    (session, correlationId) => reportSessionEnd(session, correlationId, logout),
    [logout]
  );
  if (isHydrating) return null;
  return (
    <main className={`mx-auto space-y-6 px-4 py-8 sm:px-6 ${compact ? 'max-w-3xl' : 'max-w-7xl'}`}>
      <header className={compact ? 'mx-auto max-w-3xl' : undefined}>
        <h1 className="text-2xl font-bold">{title}</h1>
        {intro && <p className="mt-1 text-sm text-(--text-secondary)">{intro}</p>}
      </header>
      {navigation}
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
        children(token, onSessionInvalid)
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
