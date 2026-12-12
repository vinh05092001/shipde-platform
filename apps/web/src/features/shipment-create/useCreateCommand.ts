'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CreateError,
  newCreateKey,
  sendCreate,
  type CreateCommand,
  type FrozenCommand,
} from './create-api';
import { keepsKey } from './create-outcome';
import { dropOtherCommandSessions, readCommand, writeCommand } from './create-store';

export interface CreateState {
  /** The key and body this tab sent for the draft; every later request resends exactly this. */
  frozen: FrozenCommand | null;
  command: CreateCommand | null;
  error: CreateError | null;
  sending: boolean;
  /** The key could not be kept for a page reload, so nothing was sent (D17, fail closed). */
  unprepared: boolean;
}

/**
 * The create command of one draft for one signed-in session. `onRecorded` runs after an answer that
 * may have changed the draft (a recorded command, a stale version, an existing command), so the
 * draft is re-read and its status follows the command.
 */
export function useCreateCommand(
  token: string,
  draftId: string,
  onExpired: () => void,
  onRecorded: () => void
) {
  const [state, setState] = useState<CreateState>(() => ({
    frozen: readCommand(token, draftId),
    command: null,
    error: null,
    sending: false,
    unprepared: false,
  }));
  const busy = useRef<AbortController | null>(null);
  const callbacks = useRef({ onExpired, onRecorded });
  useEffect(() => {
    callbacks.current = { onExpired, onRecorded };
  }, [onExpired, onRecorded]);
  useEffect(() => dropOtherCommandSessions(token), [token]);
  useEffect(() => () => busy.current?.abort(), []);

  const dispatch = useCallback(
    async (frozen: FrozenCommand, resent: boolean) => {
      const controller = new AbortController();
      busy.current = controller;
      setState((s) => ({ ...s, frozen, sending: true, error: null, unprepared: false }));
      const onStatus = (status: number) => {
        if (status === 401) callbacks.current.onExpired();
      };
      try {
        const command = await sendCreate(token, draftId, frozen, controller.signal, onStatus);
        setState((s) => ({ ...s, command, sending: false }));
        callbacks.current.onRecorded();
      } catch (caught) {
        if (controller.signal.aborted) {
          if (busy.current === controller) setState((s) => ({ ...s, sending: false }));
          return;
        }
        const error = caught instanceof CreateError ? caught : new CreateError('unknown', null);
        // A key is let go only when the answer proves nothing was recorded and storage agrees.
        const kept = keepsKey(error.kind, resent) || !writeCommand(token, draftId, null);
        setState((s) => ({ ...s, frozen: kept ? frozen : null, error, sending: false }));
        if (error.kind === 'stale' || error.kind === 'exists') callbacks.current.onRecorded();
      } finally {
        if (busy.current === controller) busy.current = null;
      }
    },
    [token, draftId]
  );

  const inFlight = () => busy.current !== null && !busy.current.signal.aborted;

  /** A first send: a new key, written before the request leaves. The ref rejects a double press. */
  const send = (version: number, carrierAccountId: string, quote_snapshot_id?: string) => {
    if (inFlight() || state.frozen || state.command) return;
    const frozen = {
      key: newCreateKey(),
      body: {
        version,
        carrier_account_id: carrierAccountId,
        ...(quote_snapshot_id && { quote_snapshot_id }),
      },
    };
    if (!writeCommand(token, draftId, frozen)) {
      setState((s) => ({ ...s, unprepared: true }));
      return;
    }
    void dispatch(frozen, false);
  };

  /** Resends the frozen key and body unchanged; the API returns the state or reconciles first. */
  const check = () => {
    if (inFlight() || !state.frozen) return;
    void dispatch(state.frozen, true);
  };

  /** Slice C: a recorded settle replaces the command on screen; the draft is re-read (D21). */
  const adopt = useCallback((command: CreateCommand) => {
    setState((s) => ({ ...s, command, error: null }));
    callbacks.current.onRecorded();
  }, []);

  return { state, send, check, adopt };
}
