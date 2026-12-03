'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClaimPolicy } from '@shipde/contracts';
import { CreateDraftError, postClaimPolicy } from './create-draft-api';
import type { DraftCommand } from './draft-command';

export interface CreateState {
  /** Held while a draft may exist: the form stays locked and a retry resends exactly this. */
  command: DraftCommand | null;
  sending: boolean;
  uncertain: boolean;
  error: CreateDraftError | null;
  /** A 403 or a session another tab replaced locks creating for this session. */
  locked: CreateDraftError | null;
  created: { policy: ClaimPolicy; correlationId: string } | null;
}

const FRESH: CreateState = {
  command: null,
  sending: false,
  uncertain: false,
  error: null,
  locked: null,
  created: null,
};

/**
 * Create-draft state for one signed-in session. The list mounts with `key={token}`, so nothing
 * here outlives the token that created it and nothing is kept in module memory (D22).
 */
export function useCreateDraft(
  token: string,
  onSessionInvalid: (correlationId: string) => void,
  /** Called after a write may have happened; `true` only for a confirmed new draft. */
  onWritten: (created: boolean) => void
) {
  const [state, setState] = useState<CreateState>(FRESH);
  const busy = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      busy.current?.abort();
    };
  }, []);

  const send = useCallback(
    async (command: DraftCommand, current: CreateState) => {
      // The ref, not rendered state, refuses a second submit (Enter) before React re-renders.
      if (busy.current || current.locked) return;
      if (current.command && current.command !== command) return;
      const wasUncertain = current.uncertain;
      const controller = new AbortController();
      busy.current = controller;
      setState((s) => ({ ...s, command, sending: true, error: null, created: null }));
      const lock = (error: CreateDraftError) =>
        setState((s) => ({ ...s, locked: s.locked ?? error }));
      try {
        const onStatus = (status: number, header: string | null) => {
          // A 403 locks as soon as its status line arrives, even if the body never does; the
          // header correlation id shows until the body's id replaces it.
          if (status === 403 && alive.current)
            lock(new CreateDraftError('forbidden', header ?? command.requestId));
        };
        const created = await postClaimPolicy(token, command, controller.signal, onStatus);
        if (controller.signal.aborted) return;
        setState({ ...FRESH, created });
        onWritten(true);
      } catch (caught) {
        if (controller.signal.aborted) return;
        const error =
          caught instanceof CreateDraftError
            ? caught
            : new CreateDraftError('unavailable', command.requestId);
        // `session` is a 401 for the still-stored token (sessionRequest checked): log out.
        if (error.kind === 'session') {
          onSessionInvalid(error.correlationId);
          return;
        }
        if (error.kind === 'replaced') {
          // Another tab signed in: lock creating and keep its newer session. If the POST went
          // out first, the draft may exist, so the command stays held and the list refreshes
          // (which sessionRequest also refuses to send with the old token).
          const uncertain = error.sent || wasUncertain;
          setState((s) => ({
            ...s,
            command: uncertain ? command : s.command,
            sending: false,
            uncertain,
            error,
            locked: error,
          }));
          if (error.sent) onWritten(false);
          return;
        }
        // Only 400 and 409 prove nothing was written. A 403 does not settle an earlier
        // uncertain send; anything else leaves the draft possibly created.
        const settled = error.kind === 'rejected' || error.kind === 'conflict';
        const uncertain = error.kind === 'forbidden' ? wasUncertain : !settled;
        setState((s) => ({
          ...s,
          command: uncertain ? command : null,
          sending: false,
          uncertain,
          error,
          // The full 403 replaces the status-line lock so its correlation id is shown.
          locked: error.kind === 'forbidden' ? error : s.locked,
        }));
        // A conflict or unknown outcome refreshes the list so the shop sees what exists.
        if (error.kind === 'conflict' || error.kind === 'unavailable') onWritten(false);
      } finally {
        if (busy.current === controller) busy.current = null;
      }
    },
    [token, onSessionInvalid, onWritten]
  );

  return {
    ...state,
    submit: (command: DraftCommand) => void send(command, state),
    retry: () => {
      if (state.command) void send(state.command, state);
    },
    /** Clears a finished outcome before a new draft; a held command is never dropped. */
    dismiss: () => setState((s) => (s.command || s.sending ? s : { ...FRESH, locked: s.locked })),
  };
}
