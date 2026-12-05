'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { beginTrackingSession, type TrackingSession } from '@/features/tracking/session-end';
import {
  FindingsError,
  type FindingsRead,
  fetchFindings,
  storedSessionToken,
} from './findings-api';

type Settled = { read: FindingsRead | null; error: FindingsError | null };
type Outcome = Settled & { request: number };
type Answer = { read: FindingsRead } | { caught: unknown };

/** A stale answer (D9): the session that asked is no longer current; it is dropped whole. */
const stale = (): Settled => ({ read: null, error: new FindingsError('session_changed') });

/**
 * What an answer to a request started under `session` shows. While the session that asked is no
 * longer the stored one (another tab signed in or out), every answer is stale and is not handed
 * on. A 401 for an earlier sign-in of this tab, which `onSessionInvalid` refuses, is stale too.
 */
export function settleAnswer(
  answer: Answer,
  session: TrackingSession,
  onSessionInvalid: (correlationId: string | null, session: TrackingSession) => boolean
): Settled {
  if (storedSessionToken() !== session.token) return stale();
  if ('read' in answer) return { read: answer.read, error: null };
  const error =
    answer.caught instanceof FindingsError ? answer.caught : new FindingsError('unavailable');
  if (error.kind === 'session' && !onSessionInvalid(error.correlationId, session)) return stale();
  return { read: null, error };
}

/**
 * Server state for one waybill's findings. Mount with `key` = token + shipment id, so another
 * session or shipment starts empty. Each load or refresh aborts the previous request and drops its
 * answer; the sign-in generation is the tracking feature's (session-end.ts), shared on purpose.
 */
export function useShipmentFindings(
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
    fetchFindings(token, shipmentId, abort.signal).then(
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
    /** Kept while a refresh is pending, so the list does not flash empty. */
    read: outcome?.read ?? null,
    error: pending ? null : (outcome?.error ?? null),
    refresh,
  };
}
