import type { ClaimPolicy } from '@shipde/contracts';
import { CreateDraftError, postClaimPolicy } from './create-draft-api';
import type { DraftCommand } from './draft-command';
import {
  isStoredOwner,
  ownerEpoch,
  sameOwner,
  storedOwner,
  type SessionOwner,
} from './session-request';

export interface CreateState {
  /** Held while a draft may exist: the form stays locked and a retry resends exactly this. */
  command: DraftCommand | null;
  sending: boolean;
  uncertain: boolean;
  error: CreateDraftError | null;
  /** A 403 or a session another tab replaced locks creating for this session. */
  locked: CreateDraftError | null;
  created: { policy: ClaimPolicy; correlationId: string } | null;
  /** The stored session the held command was created under; a retry is sent only for it. */
  owner: DraftOwner | null;
}

export const FRESH: CreateState = Object.freeze({
  command: null,
  sending: false,
  uncertain: false,
  error: null,
  locked: null,
  created: null,
  owner: null,
});

/** The signed-in session a held command or a screen belongs to: the stored token AND shop. */
export type DraftOwner = SessionOwner;

/**
 * What a send reports. While its owner is still stored: to the latest mounted screen of that exact
 * owner (token AND shop), else the sender. After any owner change: only `onDetached`, and only to
 * the screen that sent it while it is still mounted (D22, review round 7).
 */
export interface DraftHandlers {
  onSessionInvalid: (correlationId: string) => void;
  /** Called after a write may have happened; `true` only for a confirmed new draft. */
  onWritten: (created: boolean) => void;
  /** The outcome for a session that is no longer the stored one; only that screen shows it. */
  onDetached: (state: CreateState) => void;
}

// The create command lives outside React so nothing that unmounts the form (a list 403, an
// AppShell remount, a permission re-check) loses an unknown outcome (D22). Memory only, one slot,
// bound to the exact token AND shop that created it: any other stored session drops it unsent, and
// so does any owner change since (`epoch`), even a switch to another shop and back (round 8).
let slot: { owner: DraftOwner; epoch: number; state: CreateState } | null = null;
let generation = 0;
let busy: AbortController | null = null;
const listeners = new Set<() => void>();
// Handlers of the mounted screens per full owner (token AND shop); the latest one hears an outcome
// for that owner. `mounted` holds every mounted screen, so a sender that left hears nothing.
const screens = new Map<string, DraftHandlers[]>();
const mounted = new Set<DraftHandlers>();
const ownerKey = (owner: DraftOwner) => JSON.stringify([owner.token, owner.merchantId]);

const emit = () => listeners.forEach((listener) => listener());

/** True while `owner` (a held command's) is exactly the stored token and shop. */
export const ownsStoredSession = isStoredOwner;

/** The latest mounted screen of exactly `owner`, if any. */
const screenOf = (owner: DraftOwner) => screens.get(ownerKey(owner))?.at(-1) ?? null;

/** The state a screen shows for a command whose owner is no longer the stored session. */
function replacedView(view: CreateState, command: DraftCommand): CreateState {
  const error = new CreateDraftError('replaced', command.requestId);
  return { ...view, sending: false, error, locked: view.locked ?? error };
}

/**
 * Drops the slot once the stored session is not its owner (any sign-in, sign-out or shop), or the
 * owner changed at all since the slot was made: A, B, A from another tab is a change too (D22).
 */
function syncOwner(): boolean {
  if (!slot || (slot.epoch === ownerEpoch() && sameOwner(slot.owner, storedOwner()))) return false;
  const dropped = slot;
  slot = null;
  generation += 1;
  // A request still pending for the old session never blocks the new one; its answer is stale
  // and its sending screen reports it. A held command is shown by its screens as replaced, never
  // kept and never sent (D22); deferred because this may run during a render.
  busy = null;
  const { command, sending } = dropped.state;
  if (command && !sending) {
    const shown = replacedView(dropped.state, command);
    const list = screens.get(ownerKey(dropped.owner)) ?? [];
    queueMicrotask(() => list.forEach((h) => h.onDetached(shown)));
  }
  return true;
}

function resyncAndNotify() {
  if (syncOwner()) emit();
}

/** The held state for the screen's `owner` (token AND shop), or FRESH when the slot is not its. */
export function draftSnapshot(owner: DraftOwner | null): CreateState {
  // Read during render: never notify synchronously, but tell every subscriber afterwards.
  if (syncOwner()) queueMicrotask(emit);
  return slot && sameOwner(slot.owner, owner) ? slot.state : FRESH;
}

export function subscribeDraft(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== 'undefined')
    window.addEventListener('storage', resyncAndNotify);
  return () => {
    listeners.delete(listener);
    // The last screen left (a sign-out unmounts the list): drop a slot whose session is gone.
    syncOwner();
    if (listeners.size === 0 && typeof window !== 'undefined')
      window.removeEventListener('storage', resyncAndNotify);
  };
}

/**
 * Registers a mounted screen's handlers under the full owner it mounted for (null: a screen whose
 * session was already replaced, which hears only its own sends); returns the unregister call.
 */
export function registerDraftScreen(owner: DraftOwner | null, handlers: DraftHandlers): () => void {
  mounted.add(handlers);
  const key = owner ? ownerKey(owner) : null;
  if (key) screens.set(key, [...(screens.get(key) ?? []), handlers]);
  return () => {
    mounted.delete(handlers);
    if (!key) return;
    const rest = (screens.get(key) ?? []).filter((h) => h !== handlers);
    if (rest.length > 0) screens.set(key, rest);
    else screens.delete(key);
  };
}

/** Sends a new command under the stored session, which must be the screen's full `owner`. */
export function submitDraft(
  screen: DraftOwner | null,
  command: DraftCommand,
  view: CreateState,
  initiator: DraftHandlers
): Promise<void> {
  const owner = storedOwner();
  if (!owner || !sameOwner(owner, screen)) {
    // Another tab signed in: never send under it; this screen alone shows the lock.
    initiator.onDetached(replacedView(view, command));
    return Promise.resolve();
  }
  return send(owner, command, view, initiator, false);
}

/**
 * Resends the command `view` holds, only under the exact token AND shop recorded with it, compared
 * with the stored session at the moment of sending (never after the slot was dropped).
 */
export function retryDraft(view: CreateState, initiator: DraftHandlers): Promise<void> {
  if (!view.command) return Promise.resolve();
  return send(view.owner, view.command, view, initiator, true);
}

/** The answer lands in the slot even if the screen that sent it unmounted. */
async function send(
  owner: DraftOwner | null,
  command: DraftCommand,
  view: CreateState,
  initiator: DraftHandlers,
  retry: boolean
): Promise<void> {
  if (!owner || !ownsStoredSession(owner)) {
    initiator.onDetached(replacedView(view, command));
    return;
  }
  syncOwner();
  // The sender hears an outcome only while it is mounted (a click proves it is, a later answer not).
  const sender = () => (mounted.has(initiator) ? initiator : null);
  const current = slot && sameOwner(slot.owner, owner) ? slot.state : FRESH;
  // The module flag, not rendered state, refuses a second submit (Enter) before React re-renders.
  if (busy || current.locked) return;
  // A retry resends only the command the store holds; a new command only when none is held.
  if (retry ? current.command !== command : current.command !== null) return;
  const wasUncertain = current.uncertain;
  const mine = generation;
  const controller = new AbortController();
  busy = controller;
  slot = {
    owner,
    epoch: ownerEpoch(),
    state: { ...current, command, owner, sending: true, error: null, created: null },
  };
  let last = slot.state;
  emit();
  /**
   * Updates the slot while its owner is still stored and returns who hears the outcome's side
   * effects (refresh, logout): the latest screen of that exact owner, else the mounted sender.
   * After any owner change nothing in the store changes, only the mounted sender is shown the
   * outcome (`onDetached`), and null is returned so no screen refreshes or logs out (D22). A
   * command the store no longer holds is shown locked as replaced, never with a retry (round 9).
   */
  const apply = (change: (s: CreateState) => CreateState): DraftHandlers | null => {
    syncOwner();
    if (slot && generation === mine && sameOwner(slot.owner, owner)) {
      slot = { ...slot, state: change(slot.state) };
      last = slot.state;
      emit();
      return screenOf(owner) ?? sender();
    }
    last = change(last);
    if (last.command && !last.locked) last = replacedView({ ...last, uncertain: true }, command);
    sender()?.onDetached(last);
    return null;
  };
  try {
    const onStatus = (status: number, header: string | null) => {
      // A 403 locks as soon as its status line arrives, even if the body never does.
      if (status === 403) {
        const error = new CreateDraftError('forbidden', header ?? command.requestId);
        apply((s) => ({ ...s, locked: s.locked ?? error }));
      }
    };
    const created = await postClaimPolicy(owner, command, controller.signal, onStatus);
    apply(() => ({ ...FRESH, created }))?.onWritten(true);
  } catch (caught) {
    const error =
      caught instanceof CreateDraftError
        ? caught
        : new CreateDraftError('unavailable', command.requestId);
    // `session` is a 401 for the still-stored token (sessionRequest checked): log out, which
    // changes the stored session and so drops the slot.
    if (error.kind === 'session') {
      apply((s) => ({ ...s, sending: false }))?.onSessionInvalid(error.correlationId);
      return;
    }
    if (error.kind === 'replaced') {
      // Another tab signed in: lock creating; if the POST went out, the draft may exist (kept).
      const uncertain = error.sent || wasUncertain;
      const hears = apply((s) => ({
        ...s,
        command: uncertain ? command : s.command,
        sending: false,
        uncertain,
        error,
        locked: error,
      }));
      if (error.sent) hears?.onWritten(false);
      return;
    }
    // Only 400/409 prove nothing was written; a 403 keeps an earlier uncertain send unsettled.
    const settled = error.kind === 'rejected' || error.kind === 'conflict';
    const uncertain = error.kind === 'forbidden' ? wasUncertain : !settled;
    const hears = apply((s) => ({
      ...s,
      command: uncertain ? command : null,
      sending: false,
      uncertain,
      error,
      // The full 403 replaces the status-line lock so its correlation id is shown.
      locked: error.kind === 'forbidden' ? error : s.locked,
    }));
    // A conflict or unknown outcome refreshes the list so the shop sees what exists.
    if (error.kind === 'conflict' || error.kind === 'unavailable') hears?.onWritten(false);
  } finally {
    if (busy === controller) busy = null;
  }
}

/** Clears a finished outcome before a new draft; a held or sending command is kept. */
export function dismissDraft(owner: DraftOwner | null) {
  resyncAndNotify();
  if (!slot || !sameOwner(slot.owner, owner)) return;
  const s = slot.state;
  if (s.command || s.sending) return;
  slot = { ...slot, state: { ...FRESH, locked: s.locked } };
  emit();
}

/**
 * The user checked the list and gives up a held command whose outcome is unknown: the form
 * opens empty for a new draft. Never while it is sending; a lock stays.
 */
export function discardDraft(owner: DraftOwner | null) {
  resyncAndNotify();
  if (!slot || !sameOwner(slot.owner, owner) || slot.state.sending) return;
  slot = { ...slot, state: { ...FRESH, locked: slot.state.locked } };
  emit();
}

/** Test seam: forget everything, as a page reload does. */
export function resetDraftStore() {
  slot = null;
  generation += 1;
  busy = null;
  screens.clear();
  mounted.clear();
}
