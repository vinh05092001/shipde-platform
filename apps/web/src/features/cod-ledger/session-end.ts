'use client';

import { useSyncExternalStore } from 'react';
import { onAuthTokenChange } from '@/context/auth-events';
import { storedSessionToken } from '@/features/branch-activity/api';

/**
 * How the COD ledger session ended (FEAT-COD-01 D14), kept in module memory so it survives
 * AppShell remounting the page when the token clears. Bound to the exact token that got the 401
 * and to the sign-in generation it was created in: the page shows it only while signed out right
 * after that session, or (stale tab) while that token is still the page's own. Every new sign-in in
 * this tab discards it, whichever page is mounted: AuthProvider announces each token change through
 * the auth-events bus, which this module subscribes to at load. Never persisted. Every write is
 * token-checked: a report applies only for the current session token, and never replaces a record
 * bound to another token, so a late callback from an older session is a no-op.
 */
export interface SessionEnd {
  token: string;
  correlationId: string | null;
  stale: boolean;
}

interface EndRecord extends SessionEnd {
  generation: number;
}

let ended: EndRecord | null = null;
/** The last token signed in with in this tab; it stays set while signed out after it. */
let current: string | null = null;
/** The last token announced (null while signed out), to tell a new sign-in from a repeat. */
let announced: string | null = null;
/** Counts sign-ins in this tab; a record is only shown in the generation that created it. */
let generation = 0;
const listeners = new Set<() => void>();

function set(next: EndRecord | null) {
  ended = next;
  for (const listener of listeners) listener();
}

/**
 * Records a 401 for `token`. The first report (the status line, with the header id) decides: it
 * signs out only when `token` is still the stored session, so a stale tab's 401 cannot wipe a
 * newer sign-in from another tab. A later report for the same token (the body arrived) only fills
 * in the correlation id. A report for any other token is dropped: it neither signs out nor
 * touches the record.
 */
export function reportSessionEnd(token: string, correlationId: string | null, logout: () => void) {
  if (current !== null && token !== current) return;
  if (ended) {
    if (ended.token !== token || ended.generation !== generation) return;
    if (correlationId && ended.correlationId !== correlationId) set({ ...ended, correlationId });
    return;
  }
  const stale = storedSessionToken() !== token;
  set({ token, correlationId, stale, generation });
  if (!stale) logout();
}

/**
 * Called on every auth token change in this tab (AuthProvider, and the page as a fallback; repeats
 * are no-ops). A new sign-in starts a new generation, becomes the only session reports are
 * accepted for, and discards any record. Signing out (null) keeps the record and the session.
 */
export function noteAuthToken(token: string | null) {
  if (token === announced) return;
  announced = token;
  if (token === null) return;
  generation += 1;
  current = token;
  if (ended) set(null);
}

onAuthTokenChange(noteAuthToken);

/** The raw record, for tests. */
export const readSessionEnd = (): SessionEnd | null =>
  ended && { token: ended.token, correlationId: ended.correlationId, stale: ended.stale };

/** Clears the module state, for tests. */
export function resetSessionEnd() {
  ended = null;
  current = null;
  announced = null;
  generation = 0;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The record as it applies to a page holding `token` (null when it belongs to another session). */
export function visibleSessionEnd(token: string | null): SessionEnd | null {
  return selectFor(ended, token);
}

function selectFor(record: EndRecord | null, token: string | null): SessionEnd | null {
  if (!record || record.generation !== generation) return null;
  if (token === null) return record.stale ? null : record;
  return record.token === token && record.stale ? record : null;
}

export function useSessionEnd(token: string | null): SessionEnd | null {
  const record = useSyncExternalStore(
    subscribe,
    () => ended,
    () => null
  );
  return selectFor(record, token);
}
