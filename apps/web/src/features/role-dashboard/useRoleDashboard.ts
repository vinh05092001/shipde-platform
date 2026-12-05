'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  answeredStoredSession,
  canApplyResponse,
} from '@/features/carrier-performance/useCarrierPerformance';
import { fetchRoleDashboard, RoleDashboardError, type RoleDashboardPayload } from './api';

export type DashboardView =
  | { phase: 'loading' }
  | { phase: 'ready'; dashboard: RoleDashboardPayload }
  | { phase: 'failed'; error: RoleDashboardError };

const asError = (caught: unknown) =>
  caught instanceof RoleDashboardError ? caught : new RoleDashboardError('unavailable', null);

/**
 * Read controller for SCR-DASH-01 (D15). Mount inside `<RoleDashboardPanel key={token} />` so a
 * new session never sees the previous one's figures. Every reload aborts the request in flight and
 * advances the sequence, so a late answer never overwrites a newer one.
 */
export function useRoleDashboard(token: string, onExpired: () => void) {
  const [view, setView] = useState<DashboardView>({ phase: 'loading' });
  const inFlight = useRef<AbortController | null>(null);
  const requestSeq = useRef(0);

  const startFetch = useCallback(() => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    requestSeq.current += 1;
    const seq = requestSeq.current;
    const onStatus = (status: number) => {
      if (status === 401) onExpired();
    };
    fetchRoleDashboard(token, onStatus, controller.signal).then(
      (dashboard) => {
        if (!canApplyResponse(controller.signal.aborted, seq, requestSeq.current)) return;
        // Another tab replaced the session while this answer was in flight: show nothing of it.
        if (typeof window !== 'undefined' && !answeredStoredSession(token, storedSessionToken())) {
          setView({
            phase: 'failed',
            error: new RoleDashboardError('expired', dashboard.correlationId),
          });
          return;
        }
        setView({ phase: 'ready', dashboard });
      },
      (caught: unknown) => {
        if (!canApplyResponse(controller.signal.aborted, seq, requestSeq.current)) return;
        setView({ phase: 'failed', error: asError(caught) });
      }
    );
  }, [token, onExpired]);

  useEffect(() => {
    startFetch();
    return () => inFlight.current?.abort();
  }, [startFetch]);

  const reload = useCallback(() => {
    setView({ phase: 'loading' });
    startFetch();
  }, [startFetch]);

  return { view, reload };
}
