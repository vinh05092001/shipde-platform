'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { beginTrackingSession, type TrackingSession } from '../tracking/session-end';
import { storedSessionToken } from '../tracking/tracking-api';
import { fetchLabel, LabelError, type LabelRead } from './label-api';

type Settled = { read: LabelRead | null; error: LabelError | null };
type Answer = { read: LabelRead } | { caught: unknown };
export type OnSessionInvalid = (correlationId: string | null, session: TrackingSession) => boolean;

/**
 * What an answer to a request started under `session` shows (D9.2, the FEAT-TRK-04 D11.3 rule).
 * While the session that asked is no longer the stored one, every answer is stale and dropped
 * whole: no label, no reason, no lookup code. A 401 the session store refuses is stale as well.
 */
export function settleLabel(
  answer: Answer,
  session: TrackingSession,
  onSessionInvalid: OnSessionInvalid
): Settled {
  const stale = { read: null, error: new LabelError('session_changed') };
  if (storedSessionToken() !== session.token) return stale;
  if ('read' in answer) return { read: answer.read, error: null };
  const error = answer.caught instanceof LabelError ? answer.caught : new LabelError('unavailable');
  if (error.kind === 'session' && !onSessionInvalid(error.correlationId, session)) return stale;
  return { read: null, error };
}

/**
 * Server state for one shipment's label. Mount with `key` = token + shipment id. Each reload aborts
 * the previous request; the shown label stays until the new answer replaces it.
 */
export function useShipmentLabel(
  token: string,
  shipmentId: string,
  onSessionInvalid: OnSessionInvalid
) {
  const [request, setRequest] = useState(0);
  const [outcome, setOutcome] = useState<(Settled & { request: number }) | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);

  useEffect(() => {
    const abort = new AbortController();
    const session = beginTrackingSession(token);
    const settle = (answer: Answer) => {
      if (!abort.signal.aborted)
        setOutcome({ request, ...settleLabel(answer, session, sessionInvalid.current) });
    };
    fetchLabel(token, shipmentId, abort.signal).then(
      (read) => settle({ read }),
      (caught: unknown) => settle({ caught })
    );
    return () => abort.abort();
  }, [token, shipmentId, request]);

  const pending = outcome?.request !== request;
  const reload = useCallback(() => {
    if (!pending) setRequest((value) => value + 1);
  }, [pending]);
  return {
    pending,
    read: outcome?.read ?? null,
    error: pending ? null : (outcome?.error ?? null),
    reload,
  };
}
