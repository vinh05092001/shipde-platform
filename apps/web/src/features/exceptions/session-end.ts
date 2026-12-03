'use client';

import { useSyncExternalStore } from 'react';

/**
 * How the workbox session ended (D10), kept in module memory so it survives AppShell remounting
 * the page when the token clears. Bound to the exact token that got the 401: the page shows it
 * only while signed out after that token, or (stale tab) while that token is still the page's
 * own; any other auth change (a new sign-in) discards it. Never persisted. Every write is
 * token-checked: a report applies only for the page's current session token, and never replaces a
 * record bound to another token, so a late callback from an older session is a no-op.
 */
export interface SessionEnd {
  token: string;
  correlationId: string | null;
  stale: boolean;
}

let ended: SessionEnd | null = null;
/** The last token the page signed in with; it stays set while signed out after it. */
let current: string | null = null;
const listeners = new Set<() => void>();

function set(next: SessionEnd | null) {
  ended = next;
  for (const listener of listeners) listener();
}

const storedToken = () => {
  try {
    return localStorage.getItem('shipde_token');
  } catch {
    return null;
  }
};

/**
 * Records a 401 for `token`. The first report decides: it signs out only when `token` is still
 * the stored session, so a stale tab's 401 cannot wipe a newer sign-in from another tab. A later
 * report for the same token (the body arrived after the status line) only fills in the
 * correlation id. A report for any other token (an older session's late status line or body) is
 * dropped: it neither signs out nor touches the record.
 */
export function reportSessionEnd(token: string, correlationId: string | null, logout: () => void) {
  if (current !== null && token !== current) return;
  if (ended) {
    if (ended.token !== token) return;
    if (correlationId && ended.correlationId !== correlationId) set({ ...ended, correlationId });
    return;
  }
  const stale = storedToken() !== token;
  set({ token, correlationId, stale });
  if (!stale) logout();
}

/**
 * Called whenever the page's token changes. A new sign-in becomes the only session reports are
 * accepted for and drops a record bound to another session; signing out (null) keeps both.
 */
export function forgetOtherSessionEnd(token: string | null) {
  if (token === null) return;
  current = token;
  if (ended && ended.token !== token) set(null);
}

/** The raw record, for tests. */
export const readSessionEnd = () => ended;

/** Clears the module state, for tests. */
export function resetSessionEnd() {
  ended = null;
  current = null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The record as it applies to the page's current `token` (null when it belongs to another). */
export function useSessionEnd(token: string | null): SessionEnd | null {
  const record = useSyncExternalStore(
    subscribe,
    () => ended,
    () => null
  );
  if (!record) return null;
  if (token === null) return record.stale ? null : record;
  return record.token === token && record.stale ? record : null;
}
