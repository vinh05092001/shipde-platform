'use client';

import { readBrowserSession } from '@/lib/session-transport';
import { useSyncExternalStore } from 'react';
import type { LookupSource } from './exceptions-api';

/**
 * A lookup code reported for one request: `request` names the request that got the answer, and
 * `source` says where the id came from (body, header or the client's own fallback, D10).
 */
export interface Lookup {
  request: string;
  correlationId: string | null;
  source: LookupSource;
}

const RANK: Record<LookupSource, number> = { client: 0, header: 1, body: 2 };

/**
 * D10's one precedence rule: whether `next` may replace the lookup code `held`. Only a report for
 * the SAME request counts, and it replaces the held code when it has an id and the held code has
 * none, or when its source ranks higher (body `meta.correlation_id` > `x-correlation-id` header >
 * client fallback), so the body's id replaces the header's id that arrived with the status line.
 * A lower or equal source never replaces, and an id from another request never replaces or fills.
 */
export function replacesLookup(held: Lookup, next: Lookup): boolean {
  if (next.request !== held.request || next.correlationId === null) return false;
  if (held.correlationId === null) return true;
  return RANK[next.source] > RANK[held.source];
}

/**
 * How the workbox session ended (D10), kept in module memory so it survives AppShell remounting
 * the page when the token clears. Bound to the exact token that got the 401: the page shows it
 * only while signed out after that token, or (stale tab) while that token is still the page's
 * own; any other auth change (a new sign-in) discards it. Never persisted. Every write is
 * token-checked: a report applies only for the page's current session token, and never replaces a
 * record bound to another token, so a late callback from an older session is a no-op.
 */
export interface SessionEnd extends Lookup {
  token: string;
  stale: boolean;
}

let ended: SessionEnd | null = null;
/** The last token the app signed in with; it stays set while signed out after it. */
let current: string | null = null;
/** Counts sign-ins (token changes to a new non-null token) and the one the record was made in. */
let signIns = 0;
let endedIn = -1;
const listeners = new Set<() => void>();

function set(next: SessionEnd | null) {
  ended = next;
  for (const listener of listeners) listener();
}

const storedToken = () => {
  try {
    return readBrowserSession();
  } catch {
    return null;
  }
};

/**
 * Records a 401 for `token`. The first report decides and owns the record: it signs out only
 * when `token` is still the stored session, so a stale tab's 401 cannot wipe a newer sign-in from
 * another tab. A later report for the same token changes only the lookup code, and only as
 * `replacesLookup` allows (same request; fill a missing id or take a higher-precedence source:
 * body over header over client fallback), so another request's 401 can never overwrite it. A report
 * for any other token (an older session's late status line or body) is dropped.
 */
export function reportSessionEnd(token: string, report: Lookup, logout: () => void) {
  if (current !== null && token !== current) return;
  if (ended) {
    if (ended.token !== token || !replacesLookup(ended, report)) return;
    set({ ...ended, correlationId: report.correlationId, source: report.source });
    return;
  }
  const stale = storedToken() !== token;
  endedIn = signIns;
  set({ token, ...report, stale });
  if (!stale) logout();
}

/**
 * Called by AuthProvider on every auth change, whichever page is mounted (and by the exceptions
 * page itself). A new sign-in becomes the only session reports are accepted for and drops a
 * record bound to another session, so a sign-in on another page followed by a sign-out cannot
 * bring an older session's record back; signing out (null) keeps both.
 */
export function forgetOtherSessionEnd(token: string | null) {
  if (token === null) return;
  if (token !== current) signIns += 1;
  current = token;
  if (ended && ended.token !== token) set(null);
}

/** The raw record, for tests. */
export const readSessionEnd = () => ended;

/** Clears the module state, for tests. */
export function resetSessionEnd() {
  ended = null;
  current = null;
  signIns = 0;
  endedIn = -1;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The record as it applies to the page's current `token` (null when it belongs to another).
 * Signed out, it shows only a record made during the most recent sign-in, i.e. by the sign-out
 * that just happened.
 */
export function visibleSessionEnd(record: SessionEnd | null, token: string | null) {
  if (!record) return null;
  if (token === null) return !record.stale && endedIn === signIns ? record : null;
  return record.token === token && record.stale ? record : null;
}

export function useSessionEnd(token: string | null): SessionEnd | null {
  const record = useSyncExternalStore(
    subscribe,
    () => ended,
    () => null
  );
  return visibleSessionEnd(record, token);
}
