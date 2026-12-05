'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  BulkStatusError,
  loadCanManageUsers,
  postBulkStatus,
  postUserExport,
} from './bulk-status-api';
import {
  createBulkStatusCommand,
  createUserExportCommand,
  type BulkStatusAction,
  type BulkStatusCommand,
  type BulkTarget,
  type ScopeChanges,
  type UserBulkRequest,
} from './bulk-status-command';
import {
  adoptBulkSession,
  fresh,
  parkBulkSession,
  readBulkSession,
  subscribeBulkSession,
  writeBulkSession as update,
  type SessionState,
} from './bulk-status-store';

export function useUserBulkStatus(
  token: string | null,
  onSignedOut: () => void,
  onChanged: () => void
) {
  const stored = useSyncExternalStore(subscribeBulkSession, readBulkSession, readBulkSession);
  const state = stored.token === token ? stored : fresh(token);
  const inFlight = useRef<AbortController | null>(null);
  const signedOut = useRef(onSignedOut);
  useEffect(() => {
    signedOut.current = onSignedOut;
  });

  useEffect(() => {
    adoptBulkSession(token);
    const load = new AbortController();
    if (token) {
      const lock = () =>
        update(token, (s) => ({ ...s, locked: new BulkStatusError('forbidden', 'web-load') }));
      loadCanManageUsers(token, load.signal, lock, (scopeGrants) => {
        if (!load.signal.aborted) update(token, (s) => ({ ...s, scopeGrants }));
      })
        .then((allowed) => update(token, (s) => ({ ...s, allowed })))
        .catch((error: unknown) => {
          if (load.signal.aborted || !(error instanceof BulkStatusError)) return;
          // A 401 while resolving permissions ends the session like a 401 on the batch.
          update(token, () => fresh(token));
          signedOut.current();
        });
    }
    // A new or ended session aborts the old session's requests; their answers are never applied.
    // Leaving the list keeps only the lock and an unsettled command for this token.
    return () => {
      load.abort();
      inFlight.current?.abort();
      inFlight.current = null;
      parkBulkSession(token);
    };
  }, [token]);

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
      update(owner, (s) => ({
        ...s,
        command: null,
        sending: false,
        selected: [],
        result,
        lastScopeChanges: command.scopeChanges,
      }));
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

  const exportUsers = async (command: UserBulkRequest) => {
    const owner = token;
    if (!owner || !state.allowed || state.locked || inFlight.current || state.command) return;
    const controller = new AbortController();
    inFlight.current = controller;
    update(owner, (s) => ({
      ...s,
      csvCommand: command,
      csvError: null,
      csvOutcome: null,
      sending: true,
    }));
    try {
      const result = await postUserExport(owner, command, controller.signal, () =>
        update(owner, (s) => ({
          ...s,
          locked: new BulkStatusError('forbidden', command.requestId),
        }))
      );
      if (controller.signal.aborted) return;
      const skipped = result.failedIds.length;
      const exported = result.items.length - skipped;
      if (exported > 0) {
        const url = URL.createObjectURL(new Blob([result.csv], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'nhan-su-da-chon.csv';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
      }
      update(owner, (s) => ({
        ...s,
        sending: false,
        csvCommand: null,
        csvOutcome: { exported, skipped },
      }));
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
      update(owner, (s) => ({
        ...s,
        sending: false,
        csvCommand: error.kind === 'unavailable' ? command : null,
        csvError: error,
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
    signOut: () => signedOut.current(),
    /** Selection is offered only with iam:manage_users and never after a 403. */
    enabled: state.allowed && !state.locked,
    /** Selection is frozen while a batch is sending or its outcome is unknown. */
    frozen,
    toggle: (ids: string[], on: boolean) =>
      change((s) => {
        if (frozen) return s;
        const rest = s.selected.filter((id) => !ids.includes(id));
        return {
          ...s,
          selected: on ? [...rest, ...ids] : rest,
          csvCommand: null,
          csvError: null,
          csvOutcome: null,
        };
      }),
    clear: () =>
      change((s) =>
        frozen ? s : { ...s, selected: [], csvCommand: null, csvError: null, csvOutcome: null }
      ),
    exportUsers: (targets: BulkTarget[]) => {
      const command = createUserExportCommand(targets.map((target) => target.id));
      if (command) void exportUsers(command);
    },
    retryExport: () => {
      if (state.csvCommand) void exportUsers(state.csvCommand);
    },
    open: (action: BulkStatusAction, targets: BulkTarget[]) =>
      change((s) => ({
        ...s,
        draft: { action, targets },
        lastScopeChanges: undefined,
        result: null,
        error: frozen ? s.error : null,
      })),
    close: () => {
      if (token) update(token, (s) => (s.sending ? s : { ...s, draft: null, result: null }));
    },
    submit: (reason: string, scopeChanges?: ScopeChanges) => {
      const command =
        !frozen &&
        state.draft &&
        createBulkStatusCommand(state.draft.action, state.draft.targets, reason, scopeChanges);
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
