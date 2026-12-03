import { CONTENT_KEYS, FEE_PAYERS, type DraftPatch } from './draft-api';
import type { DraftValues } from './draft-form';

/**
 * D12(e): a save whose outcome is unknown survives a page reload in the same tab and the same
 * session. The exact PATCH body (its `version` is the optimistic-concurrency token; the PATCH has
 * no other header of its own) and the typed values are kept in sessionStorage under
 * (session identity, draft id). The session identity is a hash of the bearer token, so the token
 * itself is never copied and an entry is never restored under another session.
 */
export interface FrozenSave {
  patch: DraftPatch;
  values: DraftValues;
}

const PREFIX = 'shipde.draft-frozen.v1:';

/** cyrb53: a stable, synchronous 53-bit identity of the token (not a secret, only a key). */
export function sessionKey(token: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const keyOf = (token: string, id: string) => `${PREFIX}${sessionKey(token)}:${id.toLowerCase()}`;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const int = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;

function validField(k: string, v: unknown): boolean {
  switch (k) {
    case 'weight_gram':
      return int(v, 1, 1_000_000);
    case 'length_cm':
    case 'width_cm':
    case 'height_cm':
      return v === null || int(v, 1, 1000);
    case 'declared_value_vnd':
    case 'cod_vnd':
      return int(v, 0);
    case 'fee_payer':
      return FEE_PAYERS.some((p) => p === v);
    case 'note':
      return v === null || (typeof v === 'string' && v.length > 0);
    default:
      return false;
  }
}

/** A closed decode: anything that is not exactly a stored frozen save is malformed. */
function decode(raw: string): FrozenSave | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || Object.keys(parsed).length !== 2) return null;
  const { patch, values } = parsed;
  if (!isRecord(patch) || !isRecord(values) || !int(patch.version, 1)) return null;
  const fields = Object.keys(patch).filter((k) => k !== 'version');
  if (fields.length === 0 || !fields.every((k) => validField(k, patch[k]))) return null;
  const valueKeys = Object.keys(values);
  if (valueKeys.length !== CONTENT_KEYS.length) return null;
  if (!CONTENT_KEYS.every((k) => typeof values[k] === 'string')) return null;
  return { patch: patch as DraftPatch, values: values as DraftValues };
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** The frozen save of this session for this draft; a malformed entry is removed. */
export function readFrozen(token: string, id: string, store = storage()): FrozenSave | null {
  if (!store) return null;
  try {
    const raw = store.getItem(keyOf(token, id));
    if (raw === null) return null;
    const saved = decode(raw);
    if (!saved) store.removeItem(keyOf(token, id));
    return saved;
  } catch {
    return null;
  }
}

/** Keeps (or with `saved` null, ends) the frozen save of this session for this draft. */
export function writeFrozen(
  token: string,
  id: string,
  saved: FrozenSave | null,
  store = storage()
): void {
  if (!store) return;
  try {
    if (saved) store.setItem(keyOf(token, id), JSON.stringify(saved));
    else store.removeItem(keyOf(token, id));
  } catch {
    // Storage full or blocked: the save stays frozen in memory for this page.
  }
}

/**
 * Removes every frozen save that belongs to another session (another sign-in), or with `token`
 * null (signed out) every frozen save in this tab.
 */
export function dropOtherSessions(token: string | null, store = storage()): void {
  if (!store) return;
  try {
    const mine = token === null ? null : `${PREFIX}${sessionKey(token)}:`;
    const stale: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith(PREFIX) && (mine === null || !k.startsWith(mine))) stale.push(k);
    }
    for (const k of stale) store.removeItem(k);
  } catch {
    // Nothing else to do: entries of another session are never read under this one.
  }
}
