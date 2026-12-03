'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchTracking,
  storedSessionToken,
  TrackingError,
  type TrackingRead,
} from './tracking-api';
import { beginTrackingSession, type TrackingSession } from './session-end';

type Settled = { read: TrackingRead | null; error: TrackingError | null };
type Outcome = Settled & { request: number };
type Answer = { read: TrackingRead } | { caught: unknown };

/**
 * A stale answer (FEAT-TRK-04 D11.3): the session that asked is no longer current. It is dropped
 * whole: no data, no lookup code, nothing read from its response, only "session changed".
 */
const stale = (): Settled => ({ read: null, error: new TrackingError('session_changed') });

/**
 * What an answer to a request started under `session` shows. While the session that asked is no
 * longer the stored one (another tab signed in or out), every answer (data, 401, 403, 404, error
 * or late body) is stale and is not handed on. A 401 for an earlier sign-in of this tab, which
 * `onSessionInvalid` refuses, is stale as well.
 */
export function settleAnswer(
  answer: Answer,
  session: TrackingSession,
  onSessionInvalid: (correlationId: string | null, session: TrackingSession) => boolean
): Settled {
  if (storedSessionToken() !== session.token) return stale();
  if ('read' in answer) return { read: answer.read, error: null };
  const error =
    answer.caught instanceof TrackingError ? answer.caught : new TrackingError('unavailable');
  if (error.kind === 'session' && !onSessionInvalid(error.correlationId, session)) return stale();
  return { read: null, error };
}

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
    const settle = (answer: Answer) => {
      if (abort.signal.aborted) return;
      setOutcome({ request, ...settleAnswer(answer, session, sessionInvalid.current) });
    };
    fetchTracking(token, shipmentId, abort.signal).then(
      (read) => settle({ read }),
      (caught: unknown) => settle({ caught })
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
