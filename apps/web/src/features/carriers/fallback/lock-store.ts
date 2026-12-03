import { useCallback, useSyncExternalStore } from 'react';
import { onAuthTokenChange } from '@/context/auth-events';

/**
 * FEAT-CAR-09 Slice B (D9): a 403 on an account's fallback read locks that account for the token
 * that got it, with the 403's lookup code. The lock lives in module memory, keyed by token and
 * account, so it outlives the account row (closing the sheet, switching carrier tabs). Every auth
 * change clears all locks, and an answer for a token other than the current session never writes.
 */
export interface FallbackLock {
  correlationId: string | null;
}

const locks = new Map<string, FallbackLock>();
const listeners = new Set<() => void>();
/** The token of the last auth change; undefined until AuthProvider announces one. */
let session: string | null | undefined;

const keyOf = (token: string | null, accountId: string) =>
  JSON.stringify([token, accountId.toLowerCase()]);
const current = (token: string | null) => session === undefined || session === token;

function notify() {
  for (const listener of [...listeners]) listener();
}

function clear() {
  if (locks.size === 0) return;
  locks.clear();
  notify();
}

onAuthTokenChange((token) => {
  session = token;
  clear();
});

/** Locks the account for `token`; an existing lock keeps its first lookup code. */
export function lockFallback(
  token: string | null,
  accountId: string,
  correlationId: string | null
) {
  if (!current(token)) return;
  const key = keyOf(token, accountId);
  const held = locks.get(key);
  if (held && (held.correlationId !== null || correlationId === null)) return;
  locks.set(key, { correlationId: held?.correlationId ?? correlationId });
  notify();
}

/** Puts the 403 body's lookup code on an existing lock for `token`; never creates one. */
export function fillFallbackLock(token: string | null, accountId: string, correlationId: string) {
  if (!current(token)) return;
  const key = keyOf(token, accountId);
  const held = locks.get(key);
  if (!held || held.correlationId === correlationId) return;
  locks.set(key, { correlationId });
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The lock this token holds on this account, or null. */
export function readFallbackLock(token: string | null, accountId: string | null) {
  return accountId ? (locks.get(keyOf(token, accountId)) ?? null) : null;
}

export function useFallbackLock(token: string | null, accountId: string | null) {
  const read = useCallback(() => readFallbackLock(token, accountId), [token, accountId]);
  return useSyncExternalStore(subscribe, read, () => null);
}
