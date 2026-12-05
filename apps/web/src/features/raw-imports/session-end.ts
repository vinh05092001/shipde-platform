'use client';

import { useSyncExternalStore } from 'react';
import { onAuthTokenChange } from '@/context/auth-events';
import { storedSessionToken } from '@/features/branch-activity/api';

/**
 * How the data sources screen's session ended (FEAT-IMP-01 D22). Kept in module memory, bound to
 * the token that got the 401, because AppShell remounts the page when the token clears and page
 * state would lose the 401's correlation id. A new sign-in (any other token) clears it.
 */
export interface SessionEnd {
  token: string;
  correlationId: string;
  /** Another tab replaced the stored session: this tab is not signed out. */
  stale: boolean;
}

let ended: SessionEnd | null = null;
const listeners = new Set<() => void>();

function set(next: SessionEnd | null) {
  ended = next;
  for (const listener of listeners) listener();
}

/**
 * Records a 401 for `token`. It signs out only when `token` is still the stored session, so a
 * stale tab cannot wipe a newer sign-in made in another tab.
 */
export function reportSessionEnd(token: string, correlationId: string, logout: () => void) {
  if (ended?.token === token) return;
  const stale = storedSessionToken() !== token;
  set({ token, correlationId, stale });
  if (!stale) logout();
}

/** Every token change in this tab; a sign-in with another token discards the record. */
export function noteAuthToken(token: string | null) {
  if (token !== null && ended && ended.token !== token) set(null);
}

onAuthTokenChange(noteAuthToken);

/** Clears the module state, for tests. */
export function resetSessionEnd() {
  set(null);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The record as it applies to a page holding `token`: signed out after it, or the stale tab. */
export function selectSessionEnd(record: SessionEnd | null, token: string | null) {
  if (!record) return null;
  if (token === null) return record.stale ? null : record;
  return record.stale && record.token === token ? record : null;
}

export function useSessionEnd(token: string | null): SessionEnd | null {
  const record = useSyncExternalStore(
    subscribe,
    () => ended,
    () => null
  );
  return selectSessionEnd(record, token);
}

/** The raw record, for tests. */
export const readSessionEnd = () => ended;
