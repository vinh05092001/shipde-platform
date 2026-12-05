import { REASONS, type CancelReason } from './cancel-api';

/**
 * D13: the Idempotency-Key of the cancel attempt in flight, with its reason, kept per shipment in
 * sessionStorage so a reload retries the same request. The key is scoped by shop on the API, so
 * another session replaying it only reads the recorded request.
 */
export interface HeldKey {
  key: string;
  reason: CancelReason;
}

const slot = (shipmentId: string) => `shipde_cancel_key:${shipmentId.toLowerCase()}`;
const KEY = /^web-cancel-[0-9a-f]{32}$/;

/** `randomUUID` only exists on HTTPS and localhost; `getRandomValues` works on every origin. */
export const newKey = () =>
  `web-cancel-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readKey(shipmentId: string): HeldKey | null {
  try {
    const value: unknown = JSON.parse(storage()?.getItem(slot(shipmentId)) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { key, reason } = value as Record<string, unknown>;
    if (typeof key !== 'string' || !KEY.test(key)) return null;
    return REASONS.includes(reason as CancelReason)
      ? { key, reason: reason as CancelReason }
      : null;
  } catch {
    return null;
  }
}

export function holdKey(shipmentId: string, held: HeldKey) {
  try {
    storage()?.setItem(slot(shipmentId), JSON.stringify(held));
  } catch {
    // Storage full or blocked: the key still lives in memory for this page.
  }
}

export function dropKey(shipmentId: string) {
  try {
    storage()?.removeItem(slot(shipmentId));
  } catch {
    // Nothing stored.
  }
}
