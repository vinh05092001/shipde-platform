'use client';

import { readBrowserSession } from '@/lib/session-transport';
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
}

/** The (owner, session) a command was created in. It is sent with that session or not at all. */
export interface EvidenceOrigin {
  owner: string | null;
  token: string | null;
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
});

let current = blank(null, null);
let controller: AbortController | null = null;
const listeners = new Set<() => void>();

function set(next: EvidenceState) {
  current = next;
  for (const listener of listeners) listener();
}

/**
 * The session the next request in this tab would carry. AuthContext writes it on sign-in and
 * removes it in logout() before React re-renders, so it is the live session even when the panel
 * is not mounted.
 */
function liveToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return readBrowserSession();
  } catch {
    return null;
  }
}

/** What the store becomes for this owner and session; pure, so render can use it directly. */
function viewFor(state: EvidenceState, owner: string | null, token: string | null) {
  // Signing out (no owner) keeps the user's unanswered upload in memory for their next session.
  if (owner !== null && state.owner !== owner) return blank(owner, token);
  if (state.token === token) return state;
  // Results, errors and the 403 lock belong to one session. Only a send that may have been
  // stored survives, as uncertain, so the same user can resend it with the same key.
  const uncertain = state.command !== null && (state.uncertain || state.sending);
  return {
    ...blank(state.owner, token),
    command: uncertain ? state.command : null,
    uncertain,
  };
}

function bind(owner: string | null, token: string | null) {
  if (current.owner === owner && current.token === token) return;
  controller?.abort();
  controller = null;
  set(viewFor(current, owner, token));
}

/** The session ended or changed without the panel seeing it: abort and keep the send uncertain. */
function followSession() {
  if (current.token !== null && liveToken() !== current.token) bind(null, null);
}

/**
 * While a request is in flight, watch the live session even with the panel gone (the user may
 * have left the returns view): a sign-out or another sign-in aborts it and keeps it uncertain.
 */
function watchSession(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const timer = window.setInterval(followSession, 200);
  window.addEventListener('storage', followSession);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener('storage', followSession);
  };
}

async function send(command: EvidenceCommand, origin: EvidenceOrigin, onSignedOut: () => void) {
  const { owner, token } = origin;
  if (!owner || !token || current.sending || current.locked) return;
  // Created in another session (or the session ended while the file was read): never send it.
  if (current.owner !== owner || current.token !== token || liveToken() !== token) return;
  // An unsettled command must be resent as it is before a different one can go out.
  if (current.command && current.command !== command) return;
  const wasUncertain = current.uncertain;
  const ctl = new AbortController();
  controller = ctl;
  const live = () => current.owner === owner && current.token === token && liveToken() === token;
  // An answer for a session that is no longer live is dropped; the send stays uncertain.
  const mine = () => {
    if (controller !== ctl) return false;
    if (live()) return true;
    followSession();
    return false;
  };
  set({ ...current, command, sending: true, error: null, done: null });
  const unwatch = watchSession();
  try {
    const done = await postReturnEvidence(token, command, ctl.signal, (status) => {
      if (status === 403 && live() && !current.locked) {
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
    unwatch();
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
  // Signing out unmounts the panel before it renders without a session: catch that here.
  useEffect(() => followSession, []);
  const submit = useCallback(
    (command: EvidenceCommand, origin: EvidenceOrigin) => void send(command, origin, onSignedOut),
    [onSignedOut]
  );
  return {
    state,
    submit,
    retry: () => {
      if (state.command && !state.sending) submit(state.command, { owner, token });
    },
    dismissDone: () => {
      if (current.owner === owner && current.token === token) set({ ...current, done: null });
    },
  };
}
