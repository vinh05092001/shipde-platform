import { CONTENT_KEYS, type DraftPatch } from './draft-api';
import { isPatchOf, type DraftValues } from './draft-form';

/**
 * D13(e): a save whose outcome is unknown survives a page reload in the same tab and the same
 * session. Kept in sessionStorage under (session identity, draft id), one entry per draft:
 * - `frozen`: the exact PATCH body (its `version` is the optimistic-concurrency token; the PATCH has
 *   no other header of its own) and the typed values, written before the request leaves;
 * - `unsure`: no PATCH is frozen any more (a retry was answered 409), but an earlier attempt may
 *   have been stored, so no message may say the data is unchanged until a successful read.
 * The session identity is a hash of the bearer token, so the token itself is never copied and an
 * entry is never restored under another session.
 */
export type StoredSave =
  | { kind: 'frozen'; patch: DraftPatch; values: DraftValues }
  | { kind: 'unsure' };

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

/**
 * A closed decode: anything that is not exactly a stored entry is malformed. A frozen PATCH must be
 * one the editor's own builder could have made from the stored values (`isPatchOf`, D13c).
 */
function decode(raw: string): StoredSave | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const keys = Object.keys(parsed);
  if (parsed.kind === 'unsure') return keys.length === 1 ? { kind: 'unsure' } : null;
  if (parsed.kind !== 'frozen' || keys.length !== 3) return null;
  const { patch, values } = parsed;
  if (!isRecord(patch) || !isRecord(values)) return null;
  if (Object.keys(values).length !== CONTENT_KEYS.length) return null;
  if (!CONTENT_KEYS.every((k) => typeof values[k] === 'string')) return null;
  if (!isPatchOf(patch, values as DraftValues)) return null;
  return { kind: 'frozen', patch: patch as DraftPatch, values: values as DraftValues };
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** The stored save of this session for this draft; a malformed entry is removed. */
export function readSaved(token: string, id: string, store = storage()): StoredSave | null {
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

/**
 * Keeps (or with `saved` null, ends) the stored save of this session for this draft. Returns false
 * when it could not be written (no storage, quota exceeded, SecurityError): a PATCH must then not
 * leave, because its unknown outcome would not survive a reload (D13e, fail closed).
 */
export function writeSaved(
  token: string,
  id: string,
  saved: StoredSave | null,
  store = storage()
): boolean {
  if (!store) return false;
  try {
    if (saved) store.setItem(keyOf(token, id), JSON.stringify(saved));
    else store.removeItem(keyOf(token, id));
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps the stored save in step with the editor (D13e) and fails toward the safer state:
 * - `frozen` (restored, or already written by the preflight in `send`): written again; a refusal
 *   changes nothing, because the same entry is already there.
 * - `unsure` or nothing, which SETTLE a frozen PATCH: written; if storage refuses (quota), the key is
 *   removed instead (removal needs no quota), so a reload finds no PATCH to resend. That reload may
 *   lose only "outcome unknown", never offer a settled PATCH again.
 * - If the removal is refused too and a frozen entry may still be stored (`frozenKept`), the tab is
 *   `stranded`: the editor locks with no retry, because a reload here would re-offer that PATCH.
 *   A refused removal of only `unsure` is safe: a reload still says the outcome is unknown.
 */
export function persist(
  token: string,
  id: string,
  next: StoredSave | null,
  frozenKept: boolean,
  store = storage()
): { frozenKept: boolean; stranded: boolean } {
  if (next?.kind === 'frozen')
    return { frozenKept: writeSaved(token, id, next, store) || frozenKept, stranded: false };
  if (writeSaved(token, id, next, store) || (next && writeSaved(token, id, null, store)))
    return { frozenKept: false, stranded: false };
  return { frozenKept, stranded: frozenKept };
}

/**
 * Removes every stored save that belongs to another session (another sign-in), or with `token`
 * null (signed out) every stored save in this tab. `prefix` names another per-session store keyed
 * the same way (the FEAT-SHP-02 create command).
 */
export function dropOtherSessions(token: string | null, store = storage(), prefix = PREFIX): void {
  if (!store) return;
  try {
    const mine = token === null ? null : `${prefix}${sessionKey(token)}:`;
    const stale: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith(prefix) && (mine === null || !k.startsWith(mine))) stale.push(k);
    }
    for (const k of stale) store.removeItem(k);
  } catch {
    // Nothing else to do: entries of another session are never read under this one.
  }
}

/**
 * What a page reload must find for the editor fields that decide recovery (D13e): the frozen PATCH
 * with its typed values, or only "outcome unknown", or nothing. Every other field is safe to lose
 * on a reload (see D13e's state audit).
 */
export function storedOf(s: {
  frozen: DraftPatch | null;
  values: DraftValues | null;
  unsure: boolean;
}): StoredSave | null {
  if (s.frozen && s.values) return { kind: 'frozen', patch: s.frozen, values: s.values };
  return s.frozen || s.unsure ? { kind: 'unsure' } : null;
}
