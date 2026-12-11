import { readBrowserSession } from '@/lib/session-transport';
import { useSyncExternalStore } from 'react';
import type { ImportTemplateType } from '@shipde/contracts';
import { asImportRequestError, uploadBranchImport } from './api';
import {
  settlesUpload,
  type FrozenUploadCommand,
  type ImportRequestError,
  type ImportResult,
  type UploadOwner,
} from './import-state';

import type { CapabilityOff } from '@/features/shop-entitlements/capability-off';

/** 'capability_off': FEAT-ADM-06, Ship Dễ switched BULK_IMPORT off for the shop (not a role 403). */
export type ScreenLock = {
  kind: 'forbidden' | 'capability_off' | 'session';
  correlationId?: string;
  capability?: CapabilityOff;
};

const denies = (lock: ScreenLock) => lock.kind === 'forbidden' || lock.kind === 'capability_off';

/** A 403 problem's lock: the switched-off capability when the body named one, else forbidden. */
function deniedLock(problem: ImportRequestError): ScreenLock {
  return problem.capability
    ? {
        kind: 'capability_off',
        capability: problem.capability,
        correlationId: problem.correlationId,
      }
    : { kind: 'forbidden', correlationId: problem.correlationId };
}

export interface UploadSnapshot {
  readonly owner: UploadOwner | null;
  readonly templateType: ImportTemplateType;
  readonly command: FrozenUploadCommand | null;
  readonly inFlight: boolean;
  /** A chosen file's bytes are being read (kept here so a remounted form still shows it). */
  readonly reading: boolean;
  readonly outcome: { readonly result: ImportResult; readonly duplicate: boolean } | null;
  readonly error: ImportRequestError | null;
  readonly lock: ScreenLock | null;
  /** A command was discarded because another session signed in (for example in another tab). */
  readonly ownerChanged: boolean;
}

const EMPTY: UploadSnapshot = Object.freeze({
  owner: null,
  templateType: 'branches',
  command: null,
  inFlight: false,
  reading: false,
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
// Store-owned (not per form instance) so a read started by an unmounted form is still stale.
let readSeq = 0;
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
    const token = readBrowserSession();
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
  const ownerChanged = state.command !== null || state.inFlight || state.reading;
  state = Object.freeze({ ...EMPTY, owner, ownerChanged });
  return true;
}

// The one place an owner change is detected, the store reset and EVERY subscriber told.
function resyncAndNotify(): void {
  if (syncOwner()) emit();
}

export function selectImportTemplate(templateType: ImportTemplateType): boolean {
  resyncAndNotify();
  if (state.lock || state.reading || state.inFlight || state.templateType === templateType)
    return false;
  set({ templateType, command: null, outcome: null, error: null, ownerChanged: false });
  return true;
}

export function getUploadSnapshot(): UploadSnapshot {
  // Read during render: never notify synchronously (that would update other components mid
  // render), but still tell every subscriber after the render so none keeps the old owner's view.
  if (syncOwner()) queueMicrotask(emit);
  return state;
}

export const getServerUploadSnapshot = (): UploadSnapshot => EMPTY;

// A single module-level storage listener (attached while anyone subscribes) so a sign-in in
// another tab resets the store once and notifies all subscribers, not only the first one.
export function subscribeUpload(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) window.addEventListener('storage', resyncAndNotify);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', resyncAndNotify);
  };
}

export interface FileReadTicket {
  readonly seq: number;
  readonly generation: number;
  /** The session captured BEFORE the bytes are read; the command is bound to it. */
  readonly owner: UploadOwner | null;
}

/**
 * A new file was chosen: clears the previous command, result, error and owner notice, makes
 * every earlier read stale and returns the ticket the read must finish with. Null while a
 * request is pending or the screen is locked (nothing changes then).
 */
export function beginFileRead(): FileReadTicket | null {
  resyncAndNotify();
  if (state.inFlight || state.lock) return null;
  readSeq += 1;
  set({ command: null, outcome: null, error: null, ownerChanged: false, reading: true });
  return { seq: readSeq, generation, owner: state.owner };
}

/**
 * Ends a read with its command (null for an invalid or unreadable file). A stale read (a newer
 * file was chosen, or the session changed since the ticket was issued) is a pure no-op: its
 * bytes are dropped and the current owner's command, error, result and notice stay untouched.
 * Returns whether the read was still current.
 */
export function finishFileRead(
  ticket: FileReadTicket,
  command: FrozenUploadCommand | null
): boolean {
  resyncAndNotify();
  if (ticket.seq !== readSeq || ticket.generation !== generation) return false;
  if (command && !sameOwner(command.owner, state.owner)) return false;
  set({ command, reading: false });
  return true;
}

// A 403 is about the user, not the request: once denied, nothing unlocks this owner. The bare
// status-line lock (no body yet) is refined by its body: a correlation id or a switched-off capability.
function settleLock(next: ScreenLock): void {
  const prev = state.lock;
  if (!prev || !denies(prev)) return set({ lock: next });
  if (!denies(next) || prev.correlationId) return;
  if (prev.kind === 'capability_off' && next.kind === 'forbidden') return;
  set({ lock: next });
}

/**
 * A 401 or 403 from the access check, the history list or the template download (D-B1b-2):
 * locks the screen only while `owner` (the session that sent the request) is still signed in.
 */
export function lockForOwner(owner: UploadOwner | null, lock: ScreenLock): void {
  resyncAndNotify();
  if (sameOwner(owner, state.owner)) settleLock(lock);
}

/** A 401 or 403 from a detail or rows read locks the screen like lockForOwner (D-B1c-5). */
export function lockIfDenied(owner: UploadOwner, error: ImportRequestError): boolean {
  if (error.status !== 401 && error.status !== 403) return false;
  lockForOwner(
    owner,
    error.status === 401
      ? { kind: 'session', correlationId: error.correlationId }
      : deniedLock(error)
  );
  return true;
}

/** Sends the frozen command once; the answer lands in the store even if the form unmounted. */
export async function submitUpload(): Promise<void> {
  resyncAndNotify();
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
      settleLock(
        problem.status === 403
          ? deniedLock(problem)
          : { kind: 'session', correlationId: problem.correlationId }
      );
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
