import type { DraftAnswer, DraftFields } from './draft-api';

export const same = (a: DraftFields, b: DraftFields) =>
  a.subject === b.subject && a.description === b.description;

/**
 * FEAT-COM-08 D8, AC-COM-08-10: a post-create DELETE not confirmed yet. Kept per `merchant:user`,
 * so one user's submit on this browser never replaces another's unconfirmed discard.
 * - `version`: the draft it discards (null: none known). The server deletes only that version; a
 *   newer draft (another tab, the same user signed in again) answers 409 and is never erased.
 * - `values`: the created ticket's text.
 * - `verify`: a 409 named a newer version. The next read decides: the ticket's own text (this
 *   tab's save whose answer was lost) is discarded at the version read; other text is kept.
 */
export interface PendingDiscard {
  readonly version: number | null;
  readonly values: DraftFields;
  readonly verify: boolean;
}
export type PendingDiscards = Readonly<Record<string, PendingDiscard>>;

const without = (map: PendingDiscards, identity: string): PendingDiscards =>
  Object.fromEntries(Object.entries(map).filter(([key]) => key !== identity));

/** The answer to a DELETE sent for `identity` at `sent` (undefined: none was sent). */
export function settleDiscard(
  map: PendingDiscards,
  identity: string,
  sent: number | null | undefined,
  answer: DraftAnswer | null
): PendingDiscards {
  const entry = map[identity];
  if (!entry || entry.verify || entry.version !== sent) return map;
  if (answer?.kind === 'discarded') return without(map, identity);
  if (answer?.kind !== 'conflict' || answer.currentVersion === null) return map;
  return { ...map, [identity]: { ...entry, version: answer.currentVersion, verify: true } };
}

/** The read after a 409. `again`: the stored draft is the ticket's text, discard it now. */
export function verifyDiscard(
  map: PendingDiscards,
  identity: string,
  answer: DraftAnswer | null
): { map: PendingDiscards; again: boolean } {
  const entry = map[identity];
  if (!entry?.verify) return { map, again: false };
  if (answer?.kind === 'none') return { map: without(map, identity), again: false };
  if (answer?.kind !== 'draft') return { map, again: false };
  const { version, fields } = answer.draft;
  if (!same(fields, entry.values)) return { map: without(map, identity), again: false };
  return { map: { ...map, [identity]: { ...entry, version, verify: false } }, again: true };
}
