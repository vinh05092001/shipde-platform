import { DraftError, type DraftFailure, type DraftPatch, type ShipmentDraft } from './draft-api';
import { changedFields, valuesOf, type DraftValues } from './draft-form';
import type { EditorState } from './useDraftEditor';

/** What one PATCH answer does to the editor (D13 c-e). */
export interface SaveOutcome {
  /** The answer proves this PATCH was stored. */
  saved: boolean;
  /** The outcome is unknown: the exact PATCH stays frozen for an unchanged retry or a discard. */
  keepFrozen: boolean;
  /** Editing stays locked; the only action is a fresh reload (typed values replaced, nothing merged). */
  reloadOnly: boolean;
}

const SAVED: SaveOutcome = { saved: true, keepFrozen: false, reloadOnly: false };
const SETTLED: SaveOutcome = { saved: false, keepFrozen: false, reloadOnly: false };
const UNKNOWN: SaveOutcome = { saved: false, keepFrozen: true, reloadOnly: false };
const RELOAD_ONLY: SaveOutcome = { saved: false, keepFrozen: false, reloadOnly: true };

/**
 * Every answer class, for a first attempt and for a retry of a frozen PATCH. The keys are the
 * decoded kinds, so the compiler rejects a kind without a row:
 * - `saved`: 2xx that decodes as version + 1 of the same draft.
 * - `unavailable`: 2xx that does not match, 5xx, no answer, and any status not listed below.
 * - `rejected`: 400. The API validates the body before anything else and checks NO_CHANGES only
 *   after the version matched, so a 400 proves neither attempt was stored.
 * - `conflict` / `not_editable`: any 409 (VERSION_CONFLICT, SHIPMENT_NOT_EDITABLE or another code).
 *   After a retry the first attempt may have landed before the other change, so no merge is offered.
 *   A draft that is no longer editable is never edited further; the fresh reload shows its status.
 * - `unauthenticated` (401), `forbidden` (403, also locks on the status line), `not_found` (404):
 *   nothing proves the PATCH was or was not stored.
 */
export const SAVE_OUTCOMES: Record<
  'saved' | DraftFailure,
  { first: SaveOutcome; retry: SaveOutcome }
> = {
  saved: { first: SAVED, retry: SAVED },
  unavailable: { first: UNKNOWN, retry: UNKNOWN },
  rejected: { first: SETTLED, retry: SETTLED },
  conflict: { first: SETTLED, retry: RELOAD_ONLY },
  not_editable: { first: RELOAD_ONLY, retry: RELOAD_ONLY },
  unauthenticated: { first: UNKNOWN, retry: UNKNOWN },
  forbidden: { first: UNKNOWN, retry: UNKNOWN },
  not_found: { first: UNKNOWN, retry: UNKNOWN },
};

/** `error` is null when the save succeeded; `retried` when the PATCH was a frozen one resent. */
export function saveOutcome(error: DraftError | null, retried: boolean): SaveOutcome {
  const row = SAVE_OUTCOMES[error ? error.kind : 'saved'];
  return retried ? row.retry : row.first;
}

/**
 * The editor after a PATCH answer: `result` is the saved draft or the failure. The frozen PATCH is
 * kept or cleared, and the form locked to a fresh reload, only as `SAVE_OUTCOMES` says.
 */
export function afterSave(
  s: EditorState,
  patch: DraftPatch,
  result: ShipmentDraft | DraftError,
  retried: boolean
): EditorState {
  const error = result instanceof DraftError ? result : null;
  const outcome = saveOutcome(error, retried);
  if (!error) {
    const draft = result as ShipmentDraft;
    return {
      ...s,
      draft,
      values: valuesOf(draft),
      saving: false,
      saveError: null,
      frozen: null,
      reloadOnly: false,
      unsure: false,
      notice: { kind: 'saved', version: draft.version },
      revision: s.revision + 1,
    };
  }
  return {
    ...s,
    saving: false,
    saveError: error,
    frozen: outcome.keepFrozen ? patch : null,
    reloadOnly: outcome.reloadOnly,
    // A retried PATCH answered 409 may have landed on its first attempt.
    unsure: outcome.keepFrozen || (retried && outcome.reloadOnly),
  };
}

/**
 * 409 recovery: fields whose value the operator changed from the version the edit started from
 * keep their text; every other field (including `0250000` typed over 250000) takes the new version.
 */
function merged(s: EditorState, fresh: ShipmentDraft): DraftValues {
  const next = valuesOf(fresh);
  if (!s.values || !s.draft) return next;
  for (const k of changedFields(s.values, s.draft)) next[k] = s.values[k];
  return next;
}

/**
 * How a read of the current version is applied: `merge` keeps the fields the operator changed (409
 * recovery, never while a save is frozen); `fresh` replaces everything and ends a frozen save
 * (discard); `open` is the first read, which keeps a frozen save restored after a page reload.
 */
export type ReadMode = 'merge' | 'fresh' | 'open';

/**
 * A read whose status is not DRAFT (discarded, or claimed by the create command) is final for
 * editing: no PATCH can land on it any more (the API refuses every non-DRAFT status), so whatever
 * the mode, the editor shows exactly the saved version, read-only. Typed values are never merged
 * into it, a frozen or unsure save ends, and no notice asks the operator to save again (D12d, D13d).
 */
export function afterRead(s: EditorState, draft: ShipmentDraft, mode: ReadMode): EditorState {
  const final = draft.status !== 'DRAFT';
  const keepValues = mode === 'merge' && !final;
  // A frozen save is never dropped by a merge reload: only a fresh read discards it.
  if (keepValues && (s.frozen || s.reloadOnly)) return { ...s, loading: false };
  // A save restored frozen after a page reload stays frozen with the values it carries.
  if (mode === 'open' && s.frozen && !final)
    return { ...s, draft, loading: false, revision: s.revision + 1 };
  return {
    ...s,
    draft,
    values: keepValues ? merged(s, draft) : valuesOf(draft),
    loading: false,
    saveError: null,
    frozen: null,
    reloadOnly: false,
    unsure: false,
    problems: {},
    notice: keepValues ? { kind: 'reloaded', version: draft.version } : null,
    revision: s.revision + 1,
  };
}
