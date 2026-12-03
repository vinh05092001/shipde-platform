/**
 * Auth-change notifications for module-memory stores (FEAT-COD-01 D14). AuthProvider announces
 * every change of its session token (restore, sign-in, sign-out) here, whichever page is mounted,
 * so a store kept in module memory can drop state bound to an older session even while its own
 * screen is not on screen. Listeners run synchronously in subscription order.
 */
type AuthTokenListener = (token: string | null) => void;

const listeners = new Set<AuthTokenListener>();

export function onAuthTokenChange(listener: AuthTokenListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitAuthTokenChange(token: string | null): void {
  for (const listener of [...listeners]) listener(token);
}
