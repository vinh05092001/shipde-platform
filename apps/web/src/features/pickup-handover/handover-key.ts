/**
 * D10: the Idempotency-Key of the handover in flight, with the ticked shipment ids, kept per pickup
 * request in sessionStorage so a reload or "Kiểm tra lại" repeats the same key and body. The key is
 * scoped by shop on the API, so a replay only returns the recorded handover.
 */
export interface HeldHandover {
  key: string;
  ids: string[];
}

const slot = (requestId: string) => `shipde_handover_key:${requestId.toLowerCase()}`;
const KEY = /^web-handover-[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `randomUUID` only exists on HTTPS and localhost; `getRandomValues` works on every origin. */
export const newKey = () =>
  `web-handover-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readHeld(requestId: string): HeldHandover | null {
  try {
    const value: unknown = JSON.parse(storage()?.getItem(slot(requestId)) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { key, ids } = value as Record<string, unknown>;
    if (typeof key !== 'string' || !KEY.test(key) || !Array.isArray(ids) || ids.length > 100)
      return null;
    if (!ids.every((id) => typeof id === 'string' && UUID.test(id))) return null;
    return new Set(ids).size === ids.length ? { key, ids: ids as string[] } : null;
  } catch {
    return null;
  }
}

export function holdHandover(requestId: string, held: HeldHandover) {
  try {
    storage()?.setItem(slot(requestId), JSON.stringify(held));
  } catch {
    // Storage full or blocked: the key still lives in memory for this page.
  }
}

export function dropHeld(requestId: string) {
  try {
    storage()?.removeItem(slot(requestId));
  } catch {
    // Nothing stored.
  }
}
