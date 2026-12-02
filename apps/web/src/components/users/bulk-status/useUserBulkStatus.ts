'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BulkStatusError,
  loadCanManageUsers,
  postBulkStatus,
  type BulkStatusResult,
} from './bulk-status-api';
import {
  createBulkStatusCommand,
  type BulkStatusAction,
  type BulkStatusCommand,
  type BulkTarget,
} from './bulk-status-command';

/** Everything here belongs to one signed-in session and is dropped when the token changes. */
interface SessionState {
  token: string | null;
  allowed: boolean;
  selected: string[];
  draft: { action: BulkStatusAction; targets: BulkTarget[] } | null;
  /** Kept while the batch may have been committed; a retry resends exactly this. */
  command: BulkStatusCommand | null;
  sending: boolean;
  error: BulkStatusError | null;
  result: BulkStatusResult | null;
  /** A 403 locks bulk actions for the rest of the session, even when it arrives late. */
  locked: BulkStatusError | null;
}

const fresh = (token: string | null): SessionState => ({
  token,
  allowed: false,
  selected: [],
  draft: null,
  command: null,
  sending: false,
  error: null,
  result: null,
  locked: null,
});

export function useUserBulkStatus(
  token: string | null,
  onSignedOut: () => void,
  onChanged: () => void
) {
  const [stored, setStored] = useState<SessionState>(() => fresh(token));
  const state = stored.token === token ? stored : fresh(token);
  const session = useRef(token);
  const inFlight = useRef<AbortController | null>(null);

  const update = useCallback((owner: string, change: (s: SessionState) => SessionState) => {
    setStored((prev) => {
      if (owner !== session.current) return prev;
      return change(prev.token === owner ? prev : fresh(owner));
    });
  }, []);

  useEffect(() => {
    session.current = token;
    const load = new AbortController();
    if (token) {
      const lock = () =>
        update(token, (s) => ({ ...s, locked: new BulkStatusError('forbidden', 'web-load') }));
      loadCanManageUsers(token, load.signal, lock)
        .then((allowed) => update(token, (s) => ({ ...s, allowed })))
        .catch(() => undefined);
    }
    // A new or ended session aborts the old session's requests; their answers are never applied.
    return () => {
      load.abort();
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [token, update]);

  const send = async (command: BulkStatusCommand) => {
    const owner = token;
    if (!owner || state.locked || inFlight.current) return;
    const isRetry = state.command === command;
    const controller = new AbortController();
    inFlight.current = controller;
    const lock = (error: BulkStatusError) => update(owner, (s) => ({ ...s, locked: error }));
    update(owner, (s) => ({ ...s, command, sending: true, error: null, result: null }));
    try {
      const result = await postBulkStatus(owner, command, controller.signal, () =>
        lock(new BulkStatusError('forbidden', command.requestId))
      );
      if (controller.signal.aborted) return;
      update(owner, (s) => ({ ...s, command: null, sending: false, selected: [], result }));
      onChanged();
    } catch (caught) {
      if (controller.signal.aborted) return;
      const error =
        caught instanceof BulkStatusError
          ? caught
          : new BulkStatusError('unavailable', command.requestId);
      if (error.kind === 'unauthenticated') {
        update(owner, () => fresh(owner));
        return onSignedOut();
      }
      // A lost answer proves nothing, and a later 403 does not settle an earlier uncertain send.
      const keep = error.kind === 'unavailable' || (isRetry && error.kind === 'forbidden');
      update(owner, (s) => ({
        ...s,
        command: keep ? command : null,
        sending: false,
        error,
        locked: error.kind === 'forbidden' ? error : s.locked,
      }));
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  };

  const frozen = state.sending || !!state.command;
  const change = (next: (s: SessionState) => SessionState) => {
    if (token) update(token, (s) => (s.locked ? s : next(s)));
  };
  return {
    ...state,
    /** Selection is offered only with iam:manage_users and never after a 403. */
    enabled: state.allowed && !state.locked,
    /** Selection is frozen while a batch is sending or its outcome is unknown. */
    frozen,
    toggle: (ids: string[], on: boolean) =>
      change((s) => {
        if (frozen) return s;
        const rest = s.selected.filter((id) => !ids.includes(id));
        return { ...s, selected: on ? [...rest, ...ids] : rest };
      }),
    clear: () => change((s) => (frozen ? s : { ...s, selected: [] })),
    open: (action: BulkStatusAction, targets: BulkTarget[]) =>
      change((s) => ({
        ...s,
        draft: { action, targets },
        result: null,
        error: frozen ? s.error : null,
      })),
    close: () => {
      if (token) update(token, (s) => (s.sending ? s : { ...s, draft: null, result: null }));
    },
    submit: (reason: string) => {
      const command =
        !frozen &&
        state.draft &&
        createBulkStatusCommand(state.draft.action, state.draft.targets, reason);
      if (command) void send(command);
    },
    retry: () => {
      if (state.command && !state.sending) void send(state.command);
    },
    /** A new draft with only the items that failed (AC-COM-03-20). */
    retryFailed: (targets: BulkTarget[]) =>
      change((s) =>
        s.result
          ? {
              ...s,
              draft: { action: s.result.action, targets },
              selected: targets.map((t) => t.id),
              result: null,
              error: null,
            }
          : s
      ),
  };
}

export type UserBulkStatus = ReturnType<typeof useUserBulkStatus>;
