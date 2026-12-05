'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { beginTrackingSession, type TrackingSession } from '../tracking/session-end';
import { storedSessionToken } from '../tracking/tracking-api';
import { type PaperSize, PrintError, type PrintRead, printLabels } from './label-print-api';
import type { OnSessionInvalid } from './useShipmentLabel';

type Settled = { read: PrintRead | null; error: PrintError | null };
type Answer = { read: PrintRead } | { caught: unknown };

/**
 * What a print answer started under `session` shows (the FEAT-LBL-01 D9.2 rule, D7.5): while the
 * session that asked is no longer the stored one, the answer is dropped whole, recorded labels
 * included; a 401 the session store refuses is stale as well.
 */
export function settlePrint(
  answer: Answer,
  session: TrackingSession,
  onSessionInvalid: OnSessionInvalid
): Settled {
  const stale = { read: null, error: new PrintError('session_changed') };
  if (storedSessionToken() !== session.token) return stale;
  if ('read' in answer) return { read: answer.read, error: null };
  const error = answer.caught instanceof PrintError ? answer.caught : new PrintError('unavailable');
  if (error.kind === 'session' && !onSessionInvalid(error.correlationId, session)) return stale;
  return { read: null, error };
}

/**
 * One print at a time for `token` (mount with `key` = token). Each `print` records new print numbers
 * (D4); while one is pending further calls are ignored. Leaving the screen aborts the request.
 */
export function useLabelPrint(token: string, onSessionInvalid: OnSessionInvalid) {
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Settled | null>(null);
  const busy = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const sessionInvalid = useRef(onSessionInvalid);
  useEffect(() => {
    sessionInvalid.current = onSessionInvalid;
  }, [onSessionInvalid]);
  useEffect(() => () => abort.current?.abort(), []);

  const print = useCallback(
    (ids: readonly string[], paperSize: PaperSize | null) => {
      if (busy.current) return;
      busy.current = true;
      setPending(true);
      const controller = new AbortController();
      abort.current = controller;
      const session = beginTrackingSession(token);
      const settle = (answer: Answer) => {
        if (controller.signal.aborted) return;
        busy.current = false;
        setPending(false);
        setOutcome(settlePrint(answer, session, sessionInvalid.current));
      };
      printLabels(token, ids, paperSize, controller.signal).then(
        (read) => settle({ read }),
        (caught: unknown) => settle({ caught })
      );
    },
    [token]
  );
  /** Forgets the last outcome (the label screen's reload shows the fresh label, not the printed one). */
  const reset = useCallback(() => {
    if (!busy.current) setOutcome(null);
  }, []);
  return {
    reset,
    pending,
    read: pending ? null : (outcome?.read ?? null),
    error: pending ? null : (outcome?.error ?? null),
    print,
  };
}
