import type { DraftFields } from './draft-api';

/**
 * FEAT-COM-08 B, review round 3 (D8): texts of created tickets are never offered as a draft.
 * A PUT whose connection was lost may still be applied after the post-create DELETE and recreate
 * the draft; the client cannot order against it. So a created ticket's text (and every PUT text
 * whose answer never arrived) is remembered for the draft lifetime as an opaque fingerprint
 * bound to `merchant:user`, in module memory and sessionStorage (a reload of the tab keeps it).
 * Never the text itself (D8).
 */
/** The default draft lifetime (D3, `DEFAULT_FORM_DRAFT_TTL_DAYS`): a recreated draft lives as long. */
export const SUBMITTED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const KEY = 'shipde_support_submitted';
const MAX = 50;
const HASH = /^[0-9a-f]{16}$/;

interface Entry {
  readonly h: string;
  readonly at: number;
}

let memory: Entry[] = [];

/** 64-bit (two 32-bit lanes) non-reversible fingerprint of the owner and both fields. */
export function fingerprint(identity: string, fields: DraftFields): string {
  const input = `${identity}\u0000${fields.subject}\u0000${fields.description}`;
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return hex(a) + hex(b);
}

function session(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Live entries from memory and sessionStorage; anything off-shape in storage is ignored. */
function entries(now: number): Entry[] {
  let kept: unknown = [];
  try {
    kept = JSON.parse(session()?.getItem(KEY) ?? '[]');
  } catch {
    kept = [];
  }
  const stored = (Array.isArray(kept) ? (kept as unknown[]) : []).filter((e): e is Entry => {
    const r = typeof e === 'object' && e !== null ? (e as Record<string, unknown>) : null;
    return typeof r?.h === 'string' && HASH.test(r.h) && Number.isFinite(r.at);
  });
  const live = (e: Entry) => e.at <= now && now - e.at < SUBMITTED_WINDOW_MS;
  const seen = new Set<string>();
  return [...memory, ...stored]
    .filter(live)
    .sort((x, y) => y.at - x.at)
    .filter((e) => {
      if (seen.has(e.h)) return false;
      seen.add(e.h);
      return true;
    });
}

function keep(list: Entry[]): void {
  memory = list.slice(0, MAX);
  try {
    session()?.setItem(KEY, JSON.stringify(memory));
  } catch {
    // Storage full or blocked: module memory still guards this tab.
  }
}

/** Remembers texts that belong to a created ticket of `identity` (blank texts are skipped). */
export function rememberSubmitted(identity: string, texts: readonly DraftFields[]): void {
  const now = Date.now();
  const added = texts
    .filter((t) => t.subject !== '' || t.description !== '')
    .map((t) => ({ h: fingerprint(identity, t), at: now }));
  if (added.length > 0) keep([...added, ...entries(now)]);
}

/** True when `fields` is the text of a ticket `identity` created within the window. */
export function wasSubmitted(identity: string, fields: DraftFields): boolean {
  const h = fingerprint(identity, fields);
  return entries(Date.now()).some((e) => e.h === h);
}

/** Test seam. */
export function resetSubmittedGuard(): void {
  memory = [];
  try {
    session()?.removeItem(KEY);
  } catch {
    // Nothing stored.
  }
}
