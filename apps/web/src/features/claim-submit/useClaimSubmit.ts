'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { screenOwner } from '../claim-policies/session-request';
import { newIdempotencyKey, submitClaim } from './submit-claim-api';
import { IDLE, afterAnswer, type SubmitState } from './submit-view';

// Claims with a request in flight in this tab. Checked and set synchronously, so a second confirm
// (double click, Enter) sends nothing before React re-renders, even from a remounted screen (D11).
const inFlight = new Set<string>();

/**
 * Submit state for one claim screen. The key is created on the first confirm and kept until a
 * settled answer, so every retry resends the same key and body (D11). A 401 for the stored
 * session calls `onSessionInvalid` with its lookup code (D12, D13).
 */
export function useClaimSubmit(
  token: string,
  claimId: string,
  onSessionInvalid: (correlationId: string) => void
) {
  const [state, setState] = useState<SubmitState>(IDLE);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const send = useCallback(
    (key: string) => {
      if (inFlight.has(claimId)) return;
      inFlight.add(claimId);
      setState((s) => ({ ...s, key, sending: true, outcome: null }));
      // Never aborted: an answer that arrives after the screen left is simply not shown.
      void submitClaim(screenOwner(token), claimId, key, new AbortController().signal)
        .then((outcome) => {
          // sessionRequest only reports `session` for the still-stored token: sign out even if
          // this screen has left, since that session is over.
          if (outcome.kind === 'session') onSessionInvalid(outcome.correlationId);
          if (mounted.current) setState((s) => afterAnswer(s, outcome));
        })
        .finally(() => inFlight.delete(claimId));
    },
    [token, claimId, onSessionInvalid]
  );

  return {
    ...state,
    /** First confirm: a new key; refused while a key is held (only retry resends it). */
    confirm: () => {
      if (state.key === null) send(newIdempotencyKey());
    },
    /** Resends the held key and body after an unknown outcome. */
    retry: () => {
      if (state.key !== null) send(state.key);
    },
  };
}
