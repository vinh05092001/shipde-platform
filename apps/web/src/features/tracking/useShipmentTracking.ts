'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchTracking,
  storedSessionToken,
  TrackingError,
  type TrackingRead,
} from './tracking-api';
import { beginTrackingSession, type TrackingSession } from './session-end';

type Outcome = { request: number; read: TrackingRead | null; error: TrackingError | null };

/**
 * Server state for one shipment's tracking. Mount with `key` = token + shipment id, so another
 * session or shipment starts empty. Each load or refresh aborts the previous request and drops its
 * answer. An answer is applied only while the session that asked is still the stored one; a 401 is
 * handed to `onSessionInvalid` with the sign-in the request started under (see session-end.ts).
 */
export function useShipmentTracking(
  token: string,
  shipmentId: string,
  onSessionInvalid: (correlationId: string | null, session: TrackingSession) => boolean
) {
  const [request, setRequest] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    const abort = new AbortController();
    const session = beginTrackingSession(token);
    fetchTracking(token, shipmentId, abort.signal).then(
      (read) => {
        if (abort.signal.aborted) return;
        if (storedSessionToken() !== token) {
          setOutcome({ request, read: null, error: new TrackingError('session_changed') });
          return;
        }
        setOutcome({ request, read, error: null });
      },
      (caught: unknown) => {
        if (abort.signal.aborted) return;
        let error = caught instanceof TrackingError ? caught : new TrackingError('unavailable');
        if (storedSessionToken() !== token) {
          // Another tab signed in or out: its newer session must not be cleared by this answer.
          error = new TrackingError('session_changed', error.correlationId);
        } else if (
          error.kind === 'session' &&
          !sessionInvalid.current(error.correlationId, session)
        ) {
          // A 401 for an earlier sign-in in this tab: the current one is left alone.
          error = new TrackingError('session_changed', error.correlationId);
        }
        setOutcome({ request, read: null, error });
      }
    );
    return () => abort.abort();
  }, [token, shipmentId, request]);

  const pending = outcome?.request !== request;
  const refresh = useCallback(() => {
    if (!pending) setRequest((value) => value + 1);
  }, [pending]);

  return {
    pending,
    /** Shown while a refresh is pending, so the page does not flash empty. */
    read: outcome?.read ?? null,
    error: pending ? null : (outcome?.error ?? null),
    refresh,
  };
}
