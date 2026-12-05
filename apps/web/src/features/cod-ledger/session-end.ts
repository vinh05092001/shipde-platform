'use client';

import { useSyncExternalStore } from 'react';
import { onAuthTokenChange } from '@/context/auth-events';
import { storedSessionToken } from '@/features/branch-activity/api';

/**
 * How the COD ledger session ended (FEAT-COD-01 D14), kept in module memory so it survives
 * AppShell remounting the page when the token clears. Bound to the exact token that got the 401
 * and to the sign-in generation it was created in: the page shows it only while signed out right
 * after that session, or (stale tab) while that token is still the page's own. Every new sign-in in
 * this tab, even with the same token string, starts a new generation and discards it, whichever
 * page is mounted: AuthProvider announces each token change through the auth-events bus, which this
 * module subscribes to at load. Never persisted. Every write is generation-checked: a request
 * captures its {@link LedgerSession} when it starts, and a report applies only while that is still
 * the current generation, so any late callback from an older sign-in is a no-op.
 */
export interface SessionEnd {
  token: string;
  correlationId: string | null;
  stale: boolean;
}

interface EndRecord extends SessionEnd {
  generation: number;
}

/** The sign-in a request was started under: its token and this tab's sign-in generation. */
export interface LedgerSession {
  token: string;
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
 * Records a 401 for the request started under `session`. A report from any generation but the
 * current one is dropped (it neither signs out nor touches the record), so a delayed body from
 * before a re-sign-in, even with the same token, cannot act on the new sign-in. The first report
 * (the status line, with the header id) decides: it signs out only when the token is still the
 * stored session, so a stale tab's 401 cannot wipe a newer sign-in from another tab. A later report
 * in the same generation (the body arrived) only fills in the correlation id.
 */
export function reportSessionEnd(
  session: LedgerSession,
  correlationId: string | null,
  logout: () => void
) {
  if (session.generation !== generation || session.token !== current) return;
  if (ended) {
    if (ended.token !== session.token || ended.generation !== generation) return;
    if (correlationId && ended.correlationId !== correlationId) set({ ...ended, correlationId });
    return;
  }
  const stale = storedSessionToken() !== session.token;
  set({ token: session.token, correlationId, stale, generation });
  if (!stale) logout();
}

/**
 * The sign-in a request for `token` starts under. Announces `token` first (a no-op repeat when
 * AuthProvider already did): a child's effect runs before AuthProvider's, so the first request
 * after a sign-in must not capture the previous generation.
 */
export function beginLedgerSession(token: string): LedgerSession {
  noteAuthToken(token);
  return { token, generation };
}

/** Whether `session` is still this tab's current sign-in. */
export const isCurrentSession = (session: LedgerSession): boolean =>
  session.generation === generation && session.token === current;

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
