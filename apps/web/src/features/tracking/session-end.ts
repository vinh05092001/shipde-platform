'use client';

import { useSyncExternalStore } from 'react';
import { storedSessionToken } from './tracking-api';

/**
 * How the tracking session ended (FEAT-TRK-04 D11.3), kept in module memory so the 401 correlation
 * id survives AppShell remounting the screen when logout clears the token. Never persisted.
 *
 * Bound to the exact token that got the 401 and to the sign-in generation it was written in. The
 * screen announces every token it sees ({@link noteAuthToken}); each new sign-in, even with the same
 * token string, starts a new generation and discards the record. A request captures its
 * {@link TrackingSession} when it starts, and its 401 is recorded only while that is still the
 * current generation and its token is still the stored session, so a late 401 from an earlier
 * sign-in, or from a session another tab replaced, neither signs out nor writes. Leaving the page
 * (the screen unmounts without a remount in the same commit) also discards it, so a sign-in made
 * while this screen was not mounted can never show an older session's id.
 */
export interface SessionEnd {
  token: string;
  correlationId: string | null;
}

/** The sign-in a request was started under: its token and this tab's sign-in generation. */
export interface TrackingSession {
  token: string;
  generation: number;
}

interface EndRecord extends SessionEnd {
  generation: number;
}

let ended: EndRecord | null = null;
/** The last token announced (null while signed out), to tell a new sign-in from a repeat. */
let announced: string | null = null;
/** Counts sign-ins seen in this tab; a record is only shown in the generation that wrote it. */
let generation = 0;
/** Mounted screens; the record is discarded once none is left after a commit. */
let holders = 0;
const listeners = new Set<() => void>();

function set(next: EndRecord | null) {
  ended = next;
  for (const listener of listeners) listener();
}

/**
 * Called with the screen's token on every change (repeats are no-ops). A new sign-in starts a new
 * generation and discards any record; signing out (null) keeps it for the remounted screen.
 */
export function noteAuthToken(token: string | null) {
  if (token === announced) return;
  announced = token;
  if (token === null) return;
  generation += 1;
  if (ended) set(null);
}

/**
 * The sign-in a request for `token` starts under. Announces `token` first (the request effect runs
 * before the screen's own), so the first request after a sign-in never captures the previous one.
 */
export function beginTrackingSession(token: string): TrackingSession {
  noteAuthToken(token);
  return { token, generation };
}

/**
 * Records a 401 for the request started under `session` and signs out. Returns false, doing
 * nothing, when the session is no longer this tab's current sign-in or its token is no longer the
 * stored one (another tab signed in or out): that answer must not touch the newer session.
 */
export function reportSessionEnd(
  session: TrackingSession,
  correlationId: string | null,
  logout: () => void
): boolean {
  if (session.generation !== generation || session.token !== announced) return false;
  if (storedSessionToken() !== session.token) return false;
  set({ token: session.token, correlationId, generation });
  logout();
  return true;
}

/**
 * Registers a mounted screen; the returned release discards the record unless another screen
 * mounted by the next task (AppShell swaps the old screen for a new one in one commit).
 */
export function holdSessionEnd(): () => void {
  holders += 1;
  return () => {
    holders -= 1;
    setTimeout(() => {
      if (holders === 0 && ended) set(null);
    }, 0);
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const select = (record: EndRecord | null): SessionEnd | null =>
  record && record.generation === generation
    ? { token: record.token, correlationId: record.correlationId }
    : null;

/** The record for this tab's current sign-in generation, or null. */
export const readSessionEnd = (): SessionEnd | null => select(ended);

export function useSessionEnd(): SessionEnd | null {
  const record = useSyncExternalStore(
    subscribe,
    () => ended,
    () => null
  );
  return select(record);
}

/** Clears the module state, for tests. */
export function resetSessionEnd() {
  ended = null;
  announced = null;
  generation = 0;
  holders = 0;
}
