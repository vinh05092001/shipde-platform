'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  FRESH,
  discardDraft,
  dismissDraft,
  draftSnapshot,
  ownsStoredSession,
  registerDraftScreen,
  retryDraft,
  submitDraft,
  subscribeDraft,
  type CreateState,
  type DraftHandlers,
  type DraftOwner,
} from './create-draft-store';
import type { DraftCommand } from './draft-command';

export type { CreateState } from './create-draft-store';

/**
 * Create-draft state for one signed-in session: `owner`, the token AND shop the screen mounted for. The command, its pending request and its outcome
 * live in `create-draft-store.ts`, bound to the token and shop that created them, so a list 403,
 * an AppShell remount or a permission re-check never loses an unknown outcome (D22). An outcome
 * for a session another tab replaced is shown by this screen only and never kept in the store.
 */
export function useCreateDraft(
  owner: DraftOwner | null,
  onSessionInvalid: (correlationId: string) => void,
  /** Called after a write may have happened; `true` only for a confirmed new draft. */
  onWritten: (created: boolean) => void
) {
  const held = useSyncExternalStore(
    subscribeDraft,
    () => draftSnapshot(owner),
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
  // Registered under the full owner: an outcome for another shop under the same token never
  // reaches this screen (D22, review round 7).
  useEffect(() => registerDraftScreen(owner, handlers), [owner, handlers]);

  const state = detached ?? held;
  return {
    ...state,
    /** False once a held command's token or shop is no longer the stored session. */
    ownerMatch: state.command === null || ownsStoredSession(state.owner),
    submit: (command: DraftCommand) => void submitDraft(owner, command, state, handlers),
    /** Resends the held command only under the token and shop recorded with it. */
    retry: () => void retryDraft(state, handlers),
    /** Clears a finished outcome before a new draft; a held command is never dropped. */
    dismiss: () => {
      if (!detached) dismissDraft(owner);
    },
    /** Gives up a held command whose outcome is unknown (the user checked the list). */
    discard: () => {
      if (!detached) discardDraft(owner);
    },
  };
}
