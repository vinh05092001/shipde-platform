/**
 * The 401 lookup code handed from the signed-in case screen to the signed-out one (D11,
 * AC-CAS-01-10). Logout makes AppShell drop its chrome, so React remounts the whole page and the
 * screen's own state is lost. The code waits here, in this tab's memory only, keyed by the finding
 * and a fingerprint of the ended session token (never the token itself). The first signed-out
 * mount of that finding takes it once; a mount under another session discards it.
 */
const HANDOFF_MS = 5_000;

interface Handoff {
  findingId: string;
  session: string;
  correlationId: string;
  expiresAt: number;
}

let pending: Handoff | null = null;

/** FNV-1a: a one-way tag telling sessions apart without keeping the token. */
export function sessionFingerprint(token: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Called on a 401 for `token`, just before logout. */
export function handOffSessionCode(
  findingId: string,
  token: string,
  correlationId: string,
  now = Date.now()
): void {
  pending = {
    findingId,
    session: sessionFingerprint(token),
    correlationId,
    expiresAt: now + HANDOFF_MS,
  };
}

/** The code waiting for this finding's signed-out mount, without taking it (render-safe). */
export function peekSessionCode(findingId: string, now = Date.now()): string | null {
  if (!pending) return null;
  if (now >= pending.expiresAt) {
    pending = null;
    return null;
  }
  return pending.findingId === findingId ? pending.correlationId : null;
}

/** Takes the code for this finding once; any later signed-out mount shows none. */
export function takeSessionCode(findingId: string, now = Date.now()): string | null {
  const code = peekSessionCode(findingId, now);
  if (code !== null) pending = null;
  return code;
}

/** A signed-in mount: a handoff left by another (ended) session can never be shown. */
export function discardOtherSessionCode(token: string): void {
  if (pending && pending.session !== sessionFingerprint(token)) pending = null;
}
