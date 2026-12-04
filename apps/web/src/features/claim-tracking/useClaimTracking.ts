'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { screenOwner } from '../claim-policies/session-request';
import { loadClaimTracking, type TrackingOutcome } from './tracking-api';

/**
 * The tracking read of one claim screen (D14, D16): once on mount and again on `reload`. Leaving
 * the screen or a newer read aborts the older one, whose answer is then never shown. A 401 for the
 * stored session calls `onSessionInvalid` with its lookup code.
 */
export function useClaimTracking(
  token: string,
  claimId: string,
  onSessionInvalid: (correlationId: string) => void
) {
  const [outcome, setOutcome] = useState<TrackingOutcome | null>(null);
  const [loading, setLoading] = useState(true);
  const current = useRef<AbortController | null>(null);

  // Starts a read and aborts the older one. Sets state only when the answer arrives, so the mount
  // effect never sets state synchronously (`loading` starts true).
  const start = useCallback(() => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    void loadClaimTracking(screenOwner(token), claimId, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      if (next.kind === 'session') onSessionInvalid(next.correlationId);
      setOutcome(next);
      setLoading(false);
    });
  }, [token, claimId, onSessionInvalid]);

  useEffect(() => {
    start();
    return () => current.current?.abort();
  }, [start]);

  const reload = useCallback(() => {
    setLoading(true);
    start();
  }, [start]);

  return { outcome, loading, reload };
}
