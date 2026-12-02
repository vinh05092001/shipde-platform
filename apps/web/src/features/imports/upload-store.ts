import { useSyncExternalStore } from 'react';
import { asImportRequestError, uploadBranchImport } from './api';
import {
  settlesUpload,
  type FrozenUploadCommand,
  type ImportRequestError,
  type ImportResult,
  type UploadOwner,
} from './import-state';

export type ScreenLock = { kind: 'forbidden' | 'session'; correlationId?: string };

export interface UploadSnapshot {
  readonly owner: UploadOwner | null;
  readonly command: FrozenUploadCommand | null;
  readonly inFlight: boolean;
  readonly outcome: { readonly result: ImportResult; readonly duplicate: boolean } | null;
  readonly error: ImportRequestError | null;
  readonly lock: ScreenLock | null;
  /** A command was discarded because another session signed in (for example in another tab). */
  readonly ownerChanged: boolean;
}

const EMPTY: UploadSnapshot = Object.freeze({
  owner: null,
  command: null,
  inFlight: false,
  outcome: null,
  error: null,
  lock: null,
  ownerChanged: false,
});

// The upload lives outside React so an AppShell remount keeps the unsettled command, the
// pending request, its result and the 403 lock. Memory only: never written to browser storage.
// Everything is keyed to the signed-in owner; a different owner starts from EMPTY.
let state: UploadSnapshot = EMPTY;
let generation = 0;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((listener) => listener());

function set(patch: Partial<UploadSnapshot>): void {
  state = Object.freeze({ ...state, ...patch });
  emit();
}

/** The session the next request would carry: AuthContext's stored token and merchant id. */
export function currentOwner(): UploadOwner | null {
  if (typeof window === 'undefined') return null;
  try {
    const token = localStorage.getItem('shipde_token');
    const merchant: unknown = JSON.parse(localStorage.getItem('shipde_merchant') ?? 'null');
    const merchantId =
      typeof merchant === 'object' && merchant !== null && 'id' in merchant ? merchant.id : null;
    return token ? { token, merchantId: typeof merchantId === 'string' ? merchantId : '' } : null;
  } catch {
    return null;
  }
}

const sameOwner = (a: UploadOwner | null, b: UploadOwner | null) =>
  a?.token === b?.token && a?.merchantId === b?.merchantId;

/** Drops the command, result, error and lock of a previous owner; a late answer is ignored. */
function syncOwner(): boolean {
  const owner = currentOwner();
  if (sameOwner(owner, state.owner)) return false;
  generation += 1;
  const ownerChanged = state.command !== null || state.inFlight;
  state = Object.freeze({ ...EMPTY, owner, ownerChanged });
  return true;
}

export function getUploadSnapshot(): UploadSnapshot {
  syncOwner();
  return state;
}

export const getServerUploadSnapshot = (): UploadSnapshot => EMPTY;

export function subscribeUpload(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = () => {
    if (syncOwner()) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** A new file (or none yet): clears the previous result, error and owner notice. */
export function chooseCommand(command: FrozenUploadCommand | null): void {
  if (syncOwner()) emit();
  if (state.inFlight || state.lock) return;
  set({ command, outcome: null, error: null, ownerChanged: false });
}

// A 403 is about the user, not the request: once forbidden, nothing unlocks this owner.
function settleLock(next: ScreenLock): void {
  const prev = state.lock;
  if (prev?.kind !== 'forbidden' || (next.kind === 'forbidden' && !prev.correlationId)) {
    set({ lock: next });
  }
}

/** Sends the frozen command once; the answer lands in the store even if the form unmounted. */
export async function submitUpload(): Promise<void> {
  if (syncOwner()) emit();
  const { command, inFlight, lock, owner } = state;
  if (!command || inFlight || lock) return;
  if (!owner) return settleLock({ kind: 'session' }); // Signed out: never send without a session.
  if (!sameOwner(command.owner, owner)) {
    set({ command: null, error: null, ownerChanged: true });
    return;
  }
  const gen = generation;
  const live = () => gen === generation;
  set({ inFlight: true, error: null, ownerChanged: false });
  try {
    const answer = await uploadBranchImport(command, (status) => {
      if (live() && status === 403) settleLock({ kind: 'forbidden' });
    });
    if (live()) set({ command: null, outcome: answer });
  } catch (thrown) {
    if (!live()) return;
    const problem = asImportRequestError(thrown);
    if (settlesUpload(problem)) set({ command: null });
    if (problem.status === 401 || problem.status === 403) {
      const kind = problem.status === 403 ? 'forbidden' : 'session';
      settleLock({ kind, correlationId: problem.correlationId });
    } else {
      set({ error: problem });
    }
  } finally {
    if (live()) set({ inFlight: false });
  }
}

/** Test seam: forget everything (module memory outlives a single test). */
export function resetUploadStore(): void {
  generation += 1;
  state = EMPTY;
  emit();
}

export function useUploadSnapshot(): UploadSnapshot {
  return useSyncExternalStore(subscribeUpload, getUploadSnapshot, getServerUploadSnapshot);
}
