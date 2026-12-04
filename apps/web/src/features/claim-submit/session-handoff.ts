/**
 * The 401 lookup code handed from the signed-in claim screen to the signed-out one (FEAT-CLM-03
 * D12, AC-CLM-03-14; FEAT-CLM-04 AC-CLM-04-16). Logout makes AppShell drop its chrome, so React
 * remounts the whole page and the screen's own state is lost. The code waits here, in this tab's
 * memory only, keyed by the claim and a fingerprint of the ended session token (never the token
 * itself). The first signed-out mount of that claim takes it once; a mount under another session
 * discards it, and an unclaimed code expires after a few seconds.
 */
const HANDOFF_MS = 5_000;

interface Handoff {
  claimId: string;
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
  claimId: string,
  token: string,
  correlationId: string,
  now = Date.now()
): void {
  pending = {
    claimId,
    session: sessionFingerprint(token),
    correlationId,
    expiresAt: now + HANDOFF_MS,
  };
}

/** The code waiting for this claim's signed-out mount, without taking it (render-safe). */
export function peekSessionCode(claimId: string, now = Date.now()): string | null {
  if (!pending) return null;
  if (now >= pending.expiresAt) {
    pending = null;
    return null;
  }
  return pending.claimId === claimId ? pending.correlationId : null;
}

/** Takes the code for this claim once; any later signed-out mount shows none. */
export function takeSessionCode(claimId: string, now = Date.now()): string | null {
  const code = peekSessionCode(claimId, now);
  if (code !== null) pending = null;
  return code;
}

/** A signed-in mount: a handoff left by another (ended) session can never be shown. */
export function discardOtherSessionCode(token: string): void {
  if (pending && pending.session !== sessionFingerprint(token)) pending = null;
}
