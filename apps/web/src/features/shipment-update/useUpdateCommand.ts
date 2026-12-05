'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  UpdateError,
  newUpdateKey,
  sendUpdate,
  type FrozenUpdate,
  type UpdateBody,
  type UpdateCommand,
} from './update-api';
import { isSettled, keepsUpdateKey } from './update-outcome';

export interface UpdateState {
  /** The key and body in flight or unsettled; while set, only exactly these are sent again (D15). */
  frozen: FrozenUpdate | null;
  command: UpdateCommand | null;
  error: UpdateError | null;
  sending: boolean;
}

/**
 * The update commands of one created shipment for one mounted session. `onRecorded` re-reads the
 * draft after an answer that may have moved its current version (an applied update, a stale one).
 */
export function useUpdateCommand(
  token: string,
  draftId: string,
  onExpired: () => void,
  onRecorded: () => void
) {
  const [state, setState] = useState<UpdateState>({
    frozen: null,
    command: null,
    error: null,
    sending: false,
  });
  const busy = useRef<AbortController | null>(null);
  const callbacks = useRef({ onExpired, onRecorded });
  useEffect(() => {
    callbacks.current = { onExpired, onRecorded };
  }, [onExpired, onRecorded]);
  useEffect(() => () => busy.current?.abort(), []);

  const dispatch = useCallback(
    async (frozen: FrozenUpdate, resent: boolean) => {
      const controller = new AbortController();
      busy.current = controller;
      setState((s) => ({ ...s, frozen, sending: true, error: null }));
      const onStatus = (status: number) => {
        if (status === 401) callbacks.current.onExpired();
      };
      try {
        const command = await sendUpdate(token, draftId, frozen, controller.signal, onStatus);
        const kept = isSettled(command) ? null : frozen;
        setState({ frozen: kept, command, error: null, sending: false });
        if (command.status === 'UPDATED') callbacks.current.onRecorded();
      } catch (caught) {
        if (controller.signal.aborted) {
          if (busy.current === controller) setState((s) => ({ ...s, sending: false }));
          return;
        }
        const error = caught instanceof UpdateError ? caught : new UpdateError('unknown', null);
        const kept = keepsUpdateKey(error.kind, resent);
        setState((s) => ({ ...s, frozen: kept ? frozen : null, error, sending: false }));
        if (error.kind === 'stale') callbacks.current.onRecorded();
      } finally {
        if (busy.current === controller) busy.current = null;
      }
    },
    [token, draftId]
  );

  const inFlight = () => busy.current !== null && !busy.current.signal.aborted;

  /** A first send: a new key for this body. The ref rejects a double press. */
  const send = (body: UpdateBody) => {
    if (inFlight() || state.frozen) return;
    void dispatch({ key: newUpdateKey(), body }, false);
  };

  /** Resends the frozen key and body unchanged; the API returns the stored command (D8). */
  const check = () => {
    if (inFlight() || !state.frozen) return;
    void dispatch(state.frozen, true);
  };

  return { state, send, check };
}
