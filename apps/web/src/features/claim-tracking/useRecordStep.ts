'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { screenOwner } from '../claim-policies/session-request';
import { newIdempotencyKey } from '../claim-submit/submit-claim-api';
import { recordStep, type StepCommand } from './record-step-api';
import { REREAD, RECORD_IDLE, afterRecordAnswer, type RecordState } from './record-view';

// Claims with a record request in flight in this tab. Checked and set synchronously, so a second
// confirm (double click, Enter) sends nothing before React re-renders (D19).
const inFlight = new Set<string>();

/**
 * Record state for one claim's tracking section (D18-D20). The key is created on the confirm and
 * kept with its command until a settled answer, so the retry resends both unchanged. A settled
 * answer calls `onSettled` (the timeline re-read); a 401 for the stored session calls
 * `onSessionInvalid`, even after the screen left, since that session is over.
 */
export function useRecordStep(
  token: string,
  claimId: string,
  onSettled: () => void,
  onSessionInvalid: (correlationId: string) => void
) {
  const [state, setState] = useState<RecordState>(RECORD_IDLE);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const send = useCallback(
    (key: string, command: StepCommand) => {
      if (inFlight.has(claimId)) return;
      inFlight.add(claimId);
      setState((s) => ({
        ...s,
        key,
        command,
        sending: true,
        outcome: null,
        attempt: s.attempt + 1,
      }));
      void recordStep(screenOwner(token), claimId, command, key)
        .then((outcome) => {
          if (outcome.kind === 'session') onSessionInvalid(outcome.correlationId);
          if (!mounted.current) return;
          setState((s) => afterRecordAnswer(s, outcome));
          if (REREAD.has(outcome.kind)) onSettled();
        })
        .finally(() => inFlight.delete(claimId));
    },
    [token, claimId, onSettled, onSessionInvalid]
  );

  return {
    ...state,
    /** A new command with a new key; refused while a key is held (only retry resends it). */
    confirm: (command: StepCommand) => {
      if (state.key === null) send(newIdempotencyKey(), command);
    },
    /** Resends the held key and command after an unknown outcome. */
    retry: () => {
      if (state.key !== null && state.command !== null) send(state.key, state.command);
    },
  };
}
