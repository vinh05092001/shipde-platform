'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DraftError,
  fetchDraft,
  saveDraft,
  type DraftPatch,
  type ShipmentDraft,
} from './draft-api';
import { buildPatch, valuesOf, type DraftValues, type Problems } from './draft-form';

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
  locked: false,
  notice: null,
  revision: 0,
};

/** 409 recovery: fields the operator changed keep their text; untouched ones take the new version. */
function merged(s: EditorState, fresh: ShipmentDraft): DraftValues {
  const next = valuesOf(fresh);
  if (!s.values || !s.draft) return next;
  const base = valuesOf(s.draft);
  for (const k of Object.keys(next) as (keyof DraftValues)[])
    if (s.values[k] !== base[k]) next[k] = s.values[k];
  return next;
}

/**
 * One draft for one signed-in session. `onExpired` runs on a 401 status line; `onForbidden` on a
 * 403 status line, before the body is read, so a broken or slow body cannot keep editing open.
 */
export function useDraftEditor(token: string, id: string, onExpired: () => void) {
  const [state, setState] = useState<EditorState>(initial);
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

  const onStatus = useCallback((status: number) => {
    if (status === 403 && mounted.current) setState((s) => ({ ...s, locked: true }));
    if (status === 401) expired.current();
  }, []);

  /** Applies a read of the current version. `keepValues` keeps what the operator typed (409 recovery). */
  const applyRead = useCallback(
    (read: Promise<ShipmentDraft>, controller: AbortController, keepValues: boolean) => {
      busy.current = controller;
      read
        .then(
          (draft) => {
            if (controller.signal.aborted) return;
            setState((s) => ({
              ...s,
              draft,
              values: keepValues ? merged(s, draft) : valuesOf(draft),
              loading: false,
              saveError: null,
              frozen: null,
              problems: {},
              notice: keepValues ? { kind: 'reloaded', version: draft.version } : null,
              revision: s.revision + 1,
            }));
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

  const load = (keepValues: boolean) => {
    if (busy.current) return;
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, loadError: null }));
    applyRead(fetchDraft(token, id, controller.signal, onStatus), controller, keepValues);
  };

  useEffect(() => {
    const controller = new AbortController();
    applyRead(fetchDraft(token, id, controller.signal, onStatus), controller, false);
    return () => controller.abort();
  }, [token, id, onStatus, applyRead]);

  const send = async (patch: DraftPatch) => {
    const controller = new AbortController();
    busy.current = controller;
    setState((s) => ({ ...s, saving: true, saveError: null, frozen: patch, notice: null }));
    try {
      const draft = await saveDraft(token, id, patch, controller.signal, onStatus);
      if (controller.signal.aborted) return;
      setState((s) => ({
        ...s,
        draft,
        values: valuesOf(draft),
        saving: false,
        frozen: null,
        notice: { kind: 'saved', version: draft.version },
        revision: s.revision + 1,
      }));
    } catch (caught) {
      if (controller.signal.aborted) return;
      const error = caught instanceof DraftError ? caught : new DraftError('unavailable', null);
      // Only a 400 or 409 proves nothing was saved; anything else keeps the exact request frozen.
      const settled = ['rejected', 'conflict', 'not_editable'].includes(error.kind);
      setState((s) => ({
        ...s,
        saving: false,
        saveError: error,
        frozen: settled ? null : patch,
        // A 403 after an unknown outcome does not settle it; keep the frozen request.
        ...(error.kind === 'forbidden' && s.frozen ? { frozen: s.frozen } : {}),
      }));
    } finally {
      if (busy.current === controller) busy.current = null;
    }
  };

  /** Submit and Enter both land here; the ref rejects a second press before React re-renders. */
  const save = () => {
    const { draft, values, locked, frozen } = state;
    if (busy.current || locked || !draft || !values || draft.status !== 'DRAFT') return;
    if (frozen) return void send(frozen);
    const { problems, patch } = buildPatch(values, draft);
    setState((s) => ({
      ...s,
      problems,
      notice: patch || Object.keys(problems).length ? null : { kind: 'unchanged' },
    }));
    if (patch) void send(patch);
  };

  const edit = (field: keyof DraftValues, value: string) => {
    if (state.saving || state.frozen || state.locked) return;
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
    reload: () => load(true),
    reloadFresh: () => load(false),
  };
}
