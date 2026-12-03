import type { ClaimPolicy } from '@shipde/contracts';
import { CreateDraftError, postClaimPolicy } from './create-draft-api';
import type { DraftCommand } from './draft-command';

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

/** The signed-in session a held command belongs to: AuthContext's stored token and shop. */
export interface DraftOwner {
  readonly token: string;
  readonly merchantId: string;
}

/** What a send reports to the screen that started it, or to the one showing it now. */
export interface DraftHandlers {
  onSessionInvalid: (correlationId: string) => void;
  /** Called after a write may have happened; `true` only for a confirmed new draft. */
  onWritten: (created: boolean) => void;
  /** The outcome for a session that is no longer the stored one; only that screen shows it. */
  onDetached: (state: CreateState) => void;
}

// The create command lives outside React so nothing that unmounts the form (a list 403, an
// AppShell remount, a permission re-check) loses an unknown outcome (D22). Memory only, one slot,
// bound to the exact token AND shop that created it: any other stored session drops it unsent.
let slot: { owner: DraftOwner; state: CreateState } | null = null;
let generation = 0;
let busy: AbortController | null = null;
const listeners = new Set<() => void>();
// Handlers of the mounted screens per token; the latest one hears a send's outcome.
const screens = new Map<string, DraftHandlers[]>();

const emit = () => listeners.forEach((listener) => listener());

export function storedOwner(): DraftOwner | null {
  if (typeof window === 'undefined') return null;
  try {
    const token = window.localStorage.getItem('shipde_token');
    const merchant: unknown = JSON.parse(window.localStorage.getItem('shipde_merchant') ?? 'null');
    const id =
      typeof merchant === 'object' && merchant !== null && 'id' in merchant ? merchant.id : null;
    return token ? { token, merchantId: typeof id === 'string' ? id : '' } : null;
  } catch {
    return null;
  }
}

const sameOwner = (a: DraftOwner | null, b: DraftOwner | null) =>
  a !== null && b !== null && a.token === b.token && a.merchantId === b.merchantId;

/** True while `owner` (a held command's) is exactly the stored token and shop. */
export const ownsStoredSession = (owner: DraftOwner | null) => sameOwner(owner, storedOwner());

/** The state a screen shows for a command whose owner is no longer the stored session. */
function replacedView(view: CreateState, command: DraftCommand): CreateState {
  const error = new CreateDraftError('replaced', command.requestId);
  return { ...view, sending: false, error, locked: view.locked ?? error };
}

/** Drops the slot once the stored session is not its owner (any sign-in, sign-out or shop). */
function syncOwner(): boolean {
  if (!slot || sameOwner(slot.owner, storedOwner())) return false;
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
    const list = screens.get(dropped.owner.token) ?? [];
    queueMicrotask(() => list.forEach((h) => h.onDetached(shown)));
  }
  return true;
}

function resyncAndNotify() {
  if (syncOwner()) emit();
}

/** The held state for `token`, or FRESH when the slot belongs to no stored session of it. */
export function draftSnapshot(token: string): CreateState {
  // Read during render: never notify synchronously, but tell every subscriber afterwards.
  if (syncOwner()) queueMicrotask(emit);
  return slot && slot.owner.token === token ? slot.state : FRESH;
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

/** Registers a mounted screen's handlers; returns the unregister call. */
export function registerDraftScreen(token: string, handlers: DraftHandlers): () => void {
  const list = screens.get(token) ?? [];
  screens.set(token, [...list, handlers]);
  return () => {
    const rest = (screens.get(token) ?? []).filter((h) => h !== handlers);
    if (rest.length > 0) screens.set(token, rest);
    else screens.delete(token);
  };
}

/** Sends a new command under the stored session, which must be `token` (the screen's). */
export function submitDraft(
  token: string,
  command: DraftCommand,
  view: CreateState,
  initiator: DraftHandlers
): Promise<void> {
  const owner = storedOwner();
  if (!owner || owner.token !== token) {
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
  const handlers = () => screens.get(owner.token)?.at(-1) ?? initiator;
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
    state: { ...current, command, owner, sending: true, error: null, created: null },
  };
  let last = slot.state;
  emit();
  /** Updates the slot while its owner is still stored; otherwise only the sending screen. */
  const apply = (change: (s: CreateState) => CreateState) => {
    syncOwner();
    if (slot && generation === mine) {
      slot = { owner: slot.owner, state: change(slot.state) };
      last = slot.state;
      emit();
    } else {
      last = change(last);
      handlers().onDetached(last);
    }
  };
  try {
    const onStatus = (status: number, header: string | null) => {
      // A 403 locks as soon as its status line arrives, even if the body never does.
      if (status === 403) {
        const error = new CreateDraftError('forbidden', header ?? command.requestId);
        apply((s) => ({ ...s, locked: s.locked ?? error }));
      }
    };
    const created = await postClaimPolicy(owner.token, command, controller.signal, onStatus);
    apply(() => ({ ...FRESH, created }));
    handlers().onWritten(true);
  } catch (caught) {
    const error =
      caught instanceof CreateDraftError
        ? caught
        : new CreateDraftError('unavailable', command.requestId);
    // `session` is a 401 for the still-stored token (sessionRequest checked): log out, which
    // changes the stored session and so drops the slot.
    if (error.kind === 'session') {
      apply((s) => ({ ...s, sending: false }));
      handlers().onSessionInvalid(error.correlationId);
      return;
    }
    if (error.kind === 'replaced') {
      // Another tab signed in: lock creating and keep its newer session. If the POST went out
      // first, the draft may exist, so the sending screen keeps showing the command.
      const uncertain = error.sent || wasUncertain;
      apply((s) => ({
        ...s,
        command: uncertain ? command : s.command,
        sending: false,
        uncertain,
        error,
        locked: error,
      }));
      if (error.sent) handlers().onWritten(false);
      return;
    }
    // Only 400 and 409 prove nothing was written. A 403 does not settle an earlier uncertain
    // send; anything else leaves the draft possibly created.
    const settled = error.kind === 'rejected' || error.kind === 'conflict';
    const uncertain = error.kind === 'forbidden' ? wasUncertain : !settled;
    apply((s) => ({
      ...s,
      command: uncertain ? command : null,
      sending: false,
      uncertain,
      error,
      // The full 403 replaces the status-line lock so its correlation id is shown.
      locked: error.kind === 'forbidden' ? error : s.locked,
    }));
    // A conflict or unknown outcome refreshes the list so the shop sees what exists.
    if (error.kind === 'conflict' || error.kind === 'unavailable') handlers().onWritten(false);
  } finally {
    if (busy === controller) busy = null;
  }
}

/** Clears a finished outcome before a new draft; a held or sending command is kept. */
export function dismissDraft(token: string) {
  resyncAndNotify();
  if (!slot || slot.owner.token !== token) return;
  const s = slot.state;
  if (s.command || s.sending) return;
  slot = { owner: slot.owner, state: { ...FRESH, locked: s.locked } };
  emit();
}

/**
 * The user checked the list and gives up a held command whose outcome is unknown: the form
 * opens empty for a new draft. Never while it is sending; a lock stays.
 */
export function discardDraft(token: string) {
  resyncAndNotify();
  if (!slot || slot.owner.token !== token || slot.state.sending) return;
  slot = { owner: slot.owner, state: { ...FRESH, locked: slot.state.locked } };
  emit();
}

/** Test seam: forget everything, as a page reload does. */
export function resetDraftStore() {
  slot = null;
  generation += 1;
  busy = null;
  screens.clear();
}
