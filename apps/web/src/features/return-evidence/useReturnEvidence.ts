'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { EvidenceError, postReturnEvidence, type EvidenceDone } from './evidence-api';
import type { EvidenceCommand } from './evidence-command';

/**
 * Upload state lives in memory outside React, keyed by the signed-in user, so it survives the
 * returns tab or the app shell remounting the panel, a late answer and a 401 sign-out. It is
 * never written to browser storage. A different user starts empty.
 */
export interface EvidenceState {
  owner: string | null;
  /** The session allowed to send. A new session re-checks access and may resend the command. */
  token: string | null;
  /** Present while sending or while the outcome is unknown; a retry resends exactly this. */
  command: EvidenceCommand | null;
  sending: boolean;
  uncertain: boolean;
  error: EvidenceError | null;
  /** A 403 locks uploads for this session, even when it arrives after the user moved on. */
  locked: EvidenceError | null;
  done: EvidenceDone | null;
  signedOut: boolean;
}

const blank = (owner: string | null, token: string | null): EvidenceState => ({
  owner,
  token,
  command: null,
  sending: false,
  uncertain: false,
  error: null,
  locked: null,
  done: null,
  signedOut: false,
});

let current = blank(null, null);
let controller: AbortController | null = null;
const listeners = new Set<() => void>();

function set(next: EvidenceState) {
  current = next;
  for (const listener of listeners) listener();
}

/** What the store becomes for this owner and session; pure, so render can use it directly. */
function viewFor(state: EvidenceState, owner: string | null, token: string | null) {
  // Signing out (no owner) keeps the user's unanswered upload in memory for their next session.
  if (owner !== null && state.owner !== owner) return blank(owner, token);
  if (state.token === token) return state;
  // A send cut off by a session change may have been stored: keep its command as uncertain.
  return {
    ...state,
    token,
    sending: false,
    uncertain: state.uncertain || state.sending,
    locked: null,
    signedOut: token === null && state.signedOut,
  };
}

function bind(owner: string | null, token: string | null) {
  if (current.owner === owner && current.token === token) return;
  controller?.abort();
  controller = null;
  set(viewFor(current, owner, token));
}

async function send(command: EvidenceCommand, onSignedOut: () => void) {
  const { token, owner } = current;
  if (!token || current.sending || current.locked) return;
  // An unsettled command must be resent as it is before a different one can go out.
  if (current.command && current.command !== command) return;
  const wasUncertain = current.uncertain;
  const ctl = new AbortController();
  controller = ctl;
  const mine = () => controller === ctl && current.owner === owner && current.token === token;
  set({ ...current, command, sending: true, error: null, done: null });
  try {
    const done = await postReturnEvidence(token, command, ctl.signal, (status) => {
      if (status === 403 && current.owner === owner && current.token === token && !current.locked) {
        set({ ...current, locked: new EvidenceError('forbidden', command.requestId) });
      }
    });
    if (!mine()) return;
    set({ ...current, command: null, sending: false, uncertain: false, done });
  } catch (caught) {
    if (!mine()) return;
    const error =
      caught instanceof EvidenceError
        ? caught
        : new EvidenceError('unavailable', command.requestId);
    if (error.kind === 'unauthenticated') {
      // A 401 stored nothing, but an earlier unanswered send may have: keep it for the next sign-in.
      set({
        ...current,
        command: wasUncertain ? command : null,
        sending: false,
        uncertain: wasUncertain,
        error: null,
        signedOut: true,
      });
      onSignedOut();
      return;
    }
    // A lost answer proves nothing, and a later 403 does not settle an earlier unanswered send.
    const uncertain = error.kind === 'unavailable' || (wasUncertain && error.kind === 'forbidden');
    set({
      ...current,
      command: uncertain ? command : null,
      sending: false,
      uncertain,
      error,
      locked: error.kind === 'forbidden' ? error : current.locked,
    });
  } finally {
    if (controller === ctl) controller = null;
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => current;

export function useReturnEvidence(
  owner: string | null,
  token: string | null,
  onSignedOut: () => void
) {
  const stored = useSyncExternalStore(subscribe, snapshot, snapshot);
  const state = viewFor(stored, owner, token);
  useEffect(() => bind(owner, token), [owner, token]);
  const submit = useCallback(
    (command: EvidenceCommand) => void send(command, onSignedOut),
    [onSignedOut]
  );
  return {
    state,
    submit,
    retry: () => {
      if (state.command && !state.sending) submit(state.command);
    },
    dismissDone: () => {
      if (current.owner === owner) set({ ...current, done: null });
    },
  };
}
