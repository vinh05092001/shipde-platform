'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MfaResetError, postMfaReset } from './mfa-reset-api';
import {
  createMfaResetCommand,
  type MfaResetCommand,
  type MfaResetTarget,
} from './mfa-reset-command';

export interface TrackedReset {
  /** Present while the command may still be committed; a retry resends exactly this. */
  command: MfaResetCommand | null;
  sending: boolean;
  uncertain: boolean;
  error: MfaResetError | null;
}

export interface ResetDone {
  target: MfaResetTarget;
  revokedSessions: number;
  correlationId: string;
}

/** Everything here belongs to one signed-in session and is dropped when the token changes. */
interface SessionState {
  token: string | null;
  target: MfaResetTarget | null;
  tracked: Record<string, TrackedReset>;
  /** A 403 locks every reset button for this session, even when it arrives after the dialog closed. */
  locked: MfaResetError | null;
  done: ResetDone | null;
}

const fresh = (token: string | null): SessionState => ({
  token,
  target: null,
  tracked: {},
  locked: null,
  done: null,
});

const without = (tracked: Record<string, TrackedReset>, id: string) =>
  Object.fromEntries(Object.entries(tracked).filter(([key]) => key !== id));

const LOCKING = new Set(['forbidden', 'fresh_mfa_required']);

export function useAdminMfaReset(token: string | null, onSignedOut: () => void) {
  const [stored, setStored] = useState<SessionState>(() => fresh(token));
  const [signedOutFor, setSignedOutFor] = useState<string | null>(null);
  const state = stored.token === token ? stored : fresh(token);
  const session = useRef(token);
  const controllers = useRef(new Map<string, AbortController>());

  useEffect(() => {
    session.current = token;
    const live = controllers.current;
    // A new or ended session aborts the old session's requests; their answers are never applied.
    return () => {
      for (const controller of live.values()) controller.abort();
      live.clear();
    };
  }, [token]);

  const update = useCallback((owner: string, change: (s: SessionState) => SessionState) => {
    setStored((prev) => {
      if (owner !== session.current) return prev;
      return change(prev.token === owner ? prev : fresh(owner));
    });
  }, []);

  const send = async (command: MfaResetCommand) => {
    const owner = token;
    const id = command.target.id;
    if (!owner || state.locked || controllers.current.has(id)) return;
    const previous = state.tracked[id];
    // An unsettled command must be resent as it is before this user can get a different one.
    if (previous?.command && previous.command !== command) return;
    const wasUncertain = previous?.uncertain ?? false;
    const controller = new AbortController();
    controllers.current.set(id, controller);
    update(owner, (s) => ({
      ...s,
      done: null,
      tracked: {
        ...s.tracked,
        [id]: { command, sending: true, uncertain: wasUncertain, error: null },
      },
    }));
    try {
      const result = await postMfaReset(owner, command, controller.signal);
      if (controller.signal.aborted) return;
      update(owner, (s) => ({
        ...s,
        target: s.target?.id === id ? null : s.target,
        tracked: without(s.tracked, id),
        done: { target: command.target, ...result },
      }));
    } catch (caught) {
      if (controller.signal.aborted) return;
      const error =
        caught instanceof MfaResetError
          ? caught
          : new MfaResetError('unavailable', command.requestId);
      if (error.kind === 'unauthenticated') {
        setSignedOutFor(owner);
        update(owner, () => fresh(owner));
        onSignedOut();
        return;
      }
      // A lost answer proves nothing. A later 403 does not settle an earlier uncertain send.
      const uncertain = error.kind === 'unavailable' || (wasUncertain && LOCKING.has(error.kind));
      update(owner, (s) => ({
        ...s,
        locked: LOCKING.has(error.kind) ? error : s.locked,
        tracked: {
          ...s.tracked,
          [id]: { command: uncertain ? command : null, sending: false, uncertain, error },
        },
      }));
    } finally {
      if (controllers.current.get(id) === controller) controllers.current.delete(id);
    }
  };

  const target = state.target;
  return {
    target,
    tracked: target ? state.tracked[target.id] : undefined,
    locked: state.locked,
    done: state.done,
    signedOut: signedOutFor !== null && (token === null || token === signedOutFor),
    open: (next: MfaResetTarget) => {
      if (token) update(token, (s) => ({ ...s, target: next, done: null }));
    },
    close: () => {
      if (token) update(token, (s) => ({ ...s, target: null }));
    },
    dismissDone: () => {
      if (token) update(token, (s) => ({ ...s, done: null }));
    },
    submit: (reason: string) => {
      const command = target && createMfaResetCommand(target, reason);
      if (command) void send(command);
    },
    retry: () => {
      const command = target && state.tracked[target.id]?.command;
      if (command) void send(command);
    },
  };
}

export type AdminMfaReset = ReturnType<typeof useAdminMfaReset>;
