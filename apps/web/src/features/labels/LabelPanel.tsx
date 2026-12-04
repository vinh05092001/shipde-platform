'use client';

import React, { useCallback, useEffect } from 'react';
import Link from 'next/link';
import { Lock } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import {
  holdSessionEnd,
  noteAuthToken,
  reportSessionEnd,
  useSessionEnd,
  type TrackingSession,
} from '../tracking/session-end';
import { storedSessionToken } from '../tracking/tracking-api';
import type { OnSessionInvalid } from './useShipmentLabel';

export function Panel({
  testId,
  icon,
  title,
  detail,
  correlationId,
  children,
}: {
  testId: string;
  icon: React.ReactNode;
  title: string;
  detail: string;
  correlationId: string | null;
  children?: React.ReactNode;
}) {
  return (
    <section role="alert" data-testid={testId} className="modern-card space-y-3 p-6">
      <h2 className="flex items-center gap-2 font-semibold">
        {icon}
        {title}
      </h2>
      <p className="text-sm text-(--text-secondary)">{detail}</p>
      <CorrelationId value={correlationId} />
      {children}
    </section>
  );
}

export const lock = <Lock aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />;

/**
 * The SCR-LABEL-01 page frame with the FEAT-LBL-01 D9.2 session binding (the FEAT-TRK-04 session-end
 * store, unchanged): `body` renders only with a token, keyed by the caller; a 401 signs out only
 * the sign-in that asked and keeps its lookup code across the AppShell remount.
 */
export function LabelSessionFrame({
  testPrefix,
  title,
  intro,
  head,
  body,
}: {
  testPrefix: string;
  title: string;
  intro: string;
  head?: React.ReactNode;
  body: (token: string, onSessionInvalid: OnSessionInvalid) => React.ReactNode;
}) {
  const { token, isHydrating, logout } = useAuth();
  const ended = useSessionEnd();
  useEffect(holdSessionEnd, []);
  useEffect(() => {
    if (!isHydrating) noteAuthToken(token);
  }, [isHydrating, token]);
  const onSessionInvalid = useCallback(
    (correlationId: string | null, session: TrackingSession) =>
      reportSessionEnd(session, correlationId, logout),
    [logout]
  );
  // Sign out only the session that got the 401 (or none); a newer stored session is kept.
  const onSignIn = useCallback(
    (event: React.MouseEvent<HTMLAnchorElement>) => {
      const stored = storedSessionToken();
      if (stored === null || stored === ended?.token) {
        logout();
        return;
      }
      event.preventDefault();
      window.location.assign('/');
    },
    [ended, logout]
  );
  if (isHydrating) return null;
  return (
    <main className="mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6">
      {head}
      <header>
        <h1 className="text-2xl font-bold">{title}</h1>
        <p className="mt-1 text-sm text-(--text-secondary)">{intro}</p>
      </header>
      {token ? (
        body(token, onSessionInvalid)
      ) : (
        <Panel
          testId={`${testPrefix}-session`}
          icon={lock}
          title="Phiên đăng nhập không còn hiệu lực"
          detail="Nhãn vận đơn đã được ẩn. Hãy đăng nhập lại để xem và in tiếp."
          correlationId={ended?.correlationId ?? null}
        >
          <Link href="/" className="btn-primary" onClick={onSignIn}>
            Đăng nhập lại
          </Link>
        </Panel>
      )}
    </main>
  );
}
