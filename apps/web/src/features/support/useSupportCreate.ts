'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { postSupportRequest, SupportRequestError } from './support-api';
import type { SupportCreateCommand } from './support-command';

export interface CreateState {
  /** Held while the ticket may exist; the text is locked and a retry resends exactly this. */
  command: SupportCreateCommand | null;
  sending: boolean;
  uncertain: boolean;
  error: SupportRequestError | null;
  /** A 403 locks the form for this session. */
  locked: SupportRequestError | null;
  created: { id: string; correlationId: string } | null;
}

/** Everything belongs to one signed-in session and is dropped when the token changes. */
interface Stored extends CreateState {
  token: string | null;
}

const fresh = (token: string | null): Stored => ({
  token,
  command: null,
  sending: false,
  uncertain: false,
  error: null,
  locked: null,
  created: null,
});

export function useSupportCreate(token: string | null, onSignedOut: () => void) {
  const [stored, setStored] = useState<Stored>(() => fresh(token));
  const state = stored.token === token ? stored : fresh(token);
  const session = useRef(token);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    session.current = token;
    // A new or ended session aborts the old session's request; its answer is never applied.
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [token]);

  const update = useCallback((owner: string, change: (s: Stored) => Stored) => {
    setStored((prev) => {
      if (owner !== session.current) return prev;
      return change(prev.token === owner ? prev : fresh(owner));
    });
  }, []);

  const send = async (command: SupportCreateCommand) => {
    const owner = token;
    // The ref, not the rendered state, rejects a second submit (Enter) before React re-renders.
    if (!owner || inFlight.current || state.locked || state.created) return;
    if (state.command && state.command !== command) return;
    const wasUncertain = state.uncertain;
    const controller = new AbortController();
    inFlight.current = controller;
    update(owner, (s) => ({ ...s, command, sending: true, error: null }));
    try {
      const created = await postSupportRequest(owner, command, controller.signal);
      if (controller.signal.aborted) return;
      update(owner, (s) => ({ ...s, command: null, sending: false, uncertain: false, created }));
    } catch (caught) {
      if (controller.signal.aborted) return;
      let error =
        caught instanceof SupportRequestError
          ? caught
          : new SupportRequestError('unavailable', command.requestId);
      if (error.kind === 'unauthenticated') {
        // Signing out clears the token; the screen then shows its signed-out state.
        update(owner, () => fresh(owner));
        onSignedOut();
        return;
      }
      // Only a 400 or 409 proves nothing was created. Any other answer (a 5xx, a 404 from a proxy)
      // proves nothing, and a later 403 does not settle an earlier uncertain send.
      const forbidden = error.kind === 'forbidden';
      const settled = error.kind === 'rejected' || error.kind === 'conflict';
      const uncertain = forbidden ? wasUncertain : !settled;
      if (uncertain && !forbidden)
        error = new SupportRequestError('unavailable', error.correlationId);
      update(owner, (s) => ({
        ...s,
        command: uncertain ? command : null,
        sending: false,
        uncertain,
        error,
        locked: forbidden ? error : s.locked,
      }));
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  };

  return {
    ...(state as CreateState),
    submit: (command: SupportCreateCommand) => void send(command),
    retry: () => {
      if (state.command) void send(state.command);
    },
  };
}
