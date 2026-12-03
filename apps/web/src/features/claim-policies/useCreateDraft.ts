'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  FRESH,
  discardDraft,
  dismissDraft,
  draftSnapshot,
  registerDraftScreen,
  sendDraft,
  subscribeDraft,
  type CreateState,
  type DraftHandlers,
} from './create-draft-store';
import type { DraftCommand } from './draft-command';

export type { CreateState } from './create-draft-store';

/**
 * Create-draft state for one signed-in session. The command, its pending request and its outcome
 * live in `create-draft-store.ts`, bound to the token and shop that created them, so a list 403,
 * an AppShell remount or a permission re-check never loses an unknown outcome (D22). An outcome
 * for a session another tab replaced is shown by this screen only and never kept in the store.
 */
export function useCreateDraft(
  token: string,
  onSessionInvalid: (correlationId: string) => void,
  /** Called after a write may have happened; `true` only for a confirmed new draft. */
  onWritten: (created: boolean) => void
) {
  const held = useSyncExternalStore(
    subscribeDraft,
    () => draftSnapshot(token),
    () => FRESH
  );
  const [detached, setDetached] = useState<CreateState | null>(null);
  const callbacks = useRef({ onSessionInvalid, onWritten });
  useEffect(() => {
    callbacks.current = { onSessionInvalid, onWritten };
  }, [onSessionInvalid, onWritten]);
  const [handlers] = useState<DraftHandlers>(() => ({
    onSessionInvalid: (id) => callbacks.current.onSessionInvalid(id),
    onWritten: (made) => callbacks.current.onWritten(made),
    onDetached: setDetached,
  }));
  useEffect(() => registerDraftScreen(token, handlers), [token, handlers]);

  const state = detached ?? held;
  return {
    ...state,
    submit: (command: DraftCommand) => void sendDraft(token, command, state, handlers),
    retry: () => {
      if (state.command) void sendDraft(token, state.command, state, handlers);
    },
    /** Clears a finished outcome before a new draft; a held command is never dropped. */
    dismiss: () => {
      if (!detached) dismissDraft(token);
    },
    /** Gives up a held command whose outcome is unknown (the user checked the list). */
    discard: () => {
      if (!detached) discardDraft(token);
    },
  };
}
