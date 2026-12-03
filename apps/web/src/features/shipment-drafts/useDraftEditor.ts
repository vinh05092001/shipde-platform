'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DraftError,
  fetchDraft,
  saveDraft,
  type DraftPatch,
  type ShipmentDraft,
} from './draft-api';
import { buildPatch, changedFields, valuesOf, type DraftValues, type Problems } from './draft-form';
import { dropOtherSessions, readFrozen, writeFrozen } from './frozen-store';
import { afterSave } from './save-outcome';

export interface EditorState {
  draft: ShipmentDraft | null;
  values: DraftValues | null;
  loadError: DraftError | null;
  loading: boolean;
  saving: boolean;
  problems: Problems;
  saveError: DraftError | null;
  /** A save whose outcome is unknown: editing stays locked and a retry resends exactly this. */
  frozen: DraftPatch | null;
  /**
   * Any 409 to a retried unknown save (the first attempt may have landed before another change), or
   * SHIPMENT_NOT_EDITABLE at any time: typed values are not merged and the form stays locked until a
   * fresh reload, which shows a non-DRAFT status read-only.
   */
  reloadOnly: boolean;
  /**
   * An earlier save's outcome is unknown (a frozen PATCH, or a retried one answered 409), so no
   * message may say the data did not change.
   */
  unsure: boolean;
  /** A 403 on any call locks editing for this session (the editor is remounted per token). */
  locked: boolean;
  notice: { kind: 'saved' | 'reloaded'; version: number } | { kind: 'unchanged' } | null;
  /** Bumped after every save or reload so the history re-reads. */
  revision: number;
}

const initial: EditorState = {
  draft: null,
  values: null,
  loadError: null,
  loading: true,
  saving: false,
  problems: {},
  saveError: null,
  frozen: null,
  reloadOnly: false,
  unsure: false,
  locked: false,
  notice: null,
  revision: 0,
};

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
type ReadMode = 'merge' | 'fresh' | 'open';

/** The editor as a page reload finds it: a frozen save of this session and draft stays frozen. */
function restored(token: string, id: string): EditorState {
  const saved = readFrozen(token, id);
  return saved ? { ...initial, frozen: saved.patch, values: saved.values, unsure: true } : initial;
}

/**
 * One draft for one signed-in session. `onExpired` runs on a 401 status line; `onForbidden` on a
 * 403 status line, before the body is read, so a broken or slow body cannot keep editing open.
 */
export function useDraftEditor(token: string, id: string, onExpired: () => void) {
  const [state, setState] = useState<EditorState>(() => restored(token, id));
  const busy = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const expired = useRef(onExpired);
  useEffect(() => {
    expired.current = onExpired;
  }, [onExpired]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      busy.current?.abort();
      busy.current = null;
    };
  }, []);

  // D12(e): the frozen PATCH outlives a page reload in this tab and session, and ends only where it
  // ends in memory (a save, a settled answer, or a successful fresh read after a discard).
  useEffect(() => dropOtherSessions(token), [token]);
  const { frozen: frozenPatch, values: frozenValues } = state;
  useEffect(() => {
    writeFrozen(
      token,
      id,
      frozenPatch && frozenValues ? { patch: frozenPatch, values: frozenValues } : null
    );
  }, [token, id, frozenPatch, frozenValues]);

  const onStatus = useCallback((status: number) => {
    if (status === 403 && mounted.current) setState((s) => ({ ...s, locked: true }));
    if (status === 401) expired.current();
  }, []);

  /** Applies a read of the current version as `mode` says. */
  const applyRead = useCallback(
    (read: Promise<ShipmentDraft>, controller: AbortController, mode: ReadMode) => {
      const keepValues = mode === 'merge';
      busy.current = controller;
      read
        .then(
          (draft) => {
            if (controller.signal.aborted) return;
            setState((s) => {
              // A frozen save is never dropped by a merge reload: only a fresh read discards it.
              if (keepValues && (s.frozen || s.reloadOnly)) return { ...s, loading: false };
              // A save restored frozen after a page reload stays frozen with the values it carries.
              if (mode === 'open' && s.frozen)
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
            });
          },
          (caught: unknown) => {
            if (controller.signal.aborted) return;
            const error =
              caught instanceof DraftError ? caught : new DraftError('unavailable', null);
            setState((s) => ({ ...s, loading: false, loadError: error }));
          }
        )
        .finally(() => {
          if (busy.current === controller) busy.current = null;
        });
    },
    []
  );

  const load = (mode: ReadMode) => {
    if (busy.current) return;
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, loadError: null }));
    applyRead(fetchDraft(token, id, controller.signal, onStatus), controller, mode);
  };

  useEffect(() => {
    const controller = new AbortController();
    applyRead(fetchDraft(token, id, controller.signal, onStatus), controller, 'open');
    return () => controller.abort();
  }, [token, id, onStatus, applyRead]);

  /** `retried` is true when `patch` is the frozen request of an earlier unknown outcome. */
  const send = async (patch: DraftPatch, retried: boolean) => {
    const controller = new AbortController();
    busy.current = controller;
    // Kept before the request leaves, so a reload while it is in flight finds it frozen.
    if (state.values) writeFrozen(token, id, { patch, values: state.values });
    setState((s) => ({ ...s, saving: true, saveError: null, frozen: patch, notice: null }));
    try {
      const draft = await saveDraft(token, id, patch, controller.signal, onStatus);
      if (controller.signal.aborted) return;
      setState((s) => afterSave(s, patch, draft, retried));
    } catch (caught) {
      if (controller.signal.aborted) return;
      const error = caught instanceof DraftError ? caught : new DraftError('unavailable', null);
      // Every answer class, first attempt and retry, is decided in one table (SAVE_OUTCOMES).
      setState((s) => afterSave(s, patch, error, retried));
    } finally {
      if (busy.current === controller) busy.current = null;
    }
  };

  /** Submit and Enter both land here; the ref rejects a second press before React re-renders. */
  const save = () => {
    const { draft, values, locked, frozen, reloadOnly } = state;
    if (busy.current || locked || reloadOnly || !draft || !values) return;
    // The frozen PATCH is resent unchanged whatever the last read showed; the API decides.
    if (frozen) return void send(frozen, true);
    if (draft.status !== 'DRAFT') return;
    const { problems, patch } = buildPatch(values, draft);
    setState((s) => ({
      ...s,
      problems,
      notice: patch || Object.keys(problems).length ? null : { kind: 'unchanged' },
    }));
    if (patch) void send(patch, false);
  };

  const edit = (field: keyof DraftValues, value: string) => {
    if (state.saving || state.frozen || state.reloadOnly || state.locked) return;
    setState((s) => {
      if (!s.values) return s;
      const problems = { ...s.problems, [field]: undefined };
      if (field.endsWith('_cm')) problems.dimensions = undefined;
      return { ...s, values: { ...s.values, [field]: value }, problems, notice: null };
    });
  };

  return {
    state,
    edit,
    save,
    retry: save,
    reload: () => load('merge'),
    reloadFresh: () => load('fresh'),
    /** Retries the first read; a save restored frozen stays frozen. */
    reopen: () => load('open'),
    /** Gives up a frozen save: a fresh read replaces typed values; the save stays frozen if it fails. */
    discard: () => load('fresh'),
  };
}
