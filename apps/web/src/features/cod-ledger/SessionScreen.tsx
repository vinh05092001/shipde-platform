'use client';

import React, { useCallback, useEffect } from 'react';
import { PageHeader } from '@/components/ui/PageHeader';
import { AlertTriangle, type LucideIcon } from 'lucide-react';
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
  headerIcon,
  secondaryActions,
  discloseReference,
  children,
}: {
  title: string;
  intro?: string;
  compact?: boolean;
  headerIcon?: LucideIcon;
  secondaryActions?: React.ReactNode;
  discloseReference?: boolean;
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
    <main
      className={`console-page console-stack${headerIcon ? ' md:px-6!' : ''}${compact ? ' console-page-compact' : ''}`}
    >
      {headerIcon ? (
        <PageHeader
          title={title}
          description={intro}
          icon={headerIcon}
          secondaryActions={token && !ended?.stale ? secondaryActions : undefined}
        />
      ) : (
        <header>
          <h1>{title}</h1>
          {intro && <p className="mt-1 text-sm text-(--text-secondary)">{intro}</p>}
        </header>
      )}
      {navigation}
      {ended?.stale ? (
        <section
          role="alert"
          data-testid="state-stale-session"
          className="modern-card console-card-pad space-y-3"
        >
          <h2 className="flex items-center gap-2 console-card-title">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Phiên đăng nhập đã thay đổi
          </h2>
          <p className="text-sm text-(--text-secondary)">
            Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.
          </p>
          <CorrelationId disclosure={discloseReference} value={ended.correlationId} />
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
          <CorrelationId disclosure={discloseReference} value={ended?.correlationId ?? null} />
        </div>
      )}
    </main>
  );
}
