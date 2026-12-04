import { type CreateInput, parseIds, SHIFTS, type Shift, sameInput } from './pickup-create-api';
import { isDate } from './pickup-list-api';

/**
 * D17: the Idempotency-Key of the pickup create in flight, with the shipments, date and shift it was
 * sent with, kept in sessionStorage so a retry, a reload or the AppShell remount after a 401 repeats
 * the same key and body. The API scopes the key by shop, so a replay only returns the recorded request.
 */
export interface HeldCreate extends CreateInput {
  key: string;
}

const SLOT = 'shipde_pickup_create_key';
const KEY = /^web-pickup-[0-9a-f]{32}$/;

/** `randomUUID` only exists on HTTPS and localhost; `getRandomValues` works on every origin. */
export const newCreateKey = () =>
  `web-pickup-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

/** D17: the held key when the same shipments, date and shift are sent again, else a new one. */
export const keyFor = (prior: HeldCreate | null, input: CreateInput) =>
  prior && sameInput(prior, input) ? prior.key : newCreateKey();

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readHeldCreate(): HeldCreate | null {
  try {
    const value: unknown = JSON.parse(storage()?.getItem(SLOT) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { key, ids, date, shift } = value as Record<string, unknown>;
    if (typeof key !== 'string' || !KEY.test(key) || !Array.isArray(ids)) return null;
    if (!ids.every((id) => typeof id === 'string')) return null;
    const parsed = parseIds(ids.join(','));
    if (!parsed || parsed.length !== ids.length) return null;
    if (typeof date !== 'string' || !isDate(date)) return null;
    if (!SHIFTS.includes(shift as Shift)) return null;
    return { key, ids: parsed, date, shift: shift as Shift };
  } catch {
    return null;
  }
}

export function holdCreate(held: HeldCreate) {
  try {
    storage()?.setItem(SLOT, JSON.stringify(held));
  } catch {
    // Storage full or blocked: the key still lives in memory for this page.
  }
}

export function dropHeldCreate() {
  try {
    storage()?.removeItem(SLOT);
  } catch {
    // Nothing stored.
  }
}
