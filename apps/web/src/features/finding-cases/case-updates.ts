import type { CaseOutcome } from './finding-case-api';

/**
 * FEAT-CAS-03 Slice B (D11): a section's own request hands its case outcome to the panel of the
 * same finding, which applies it like a read (a new case, a 401, a replaced session). In-tab
 * memory only; the panel subscribes while mounted.
 */
type Listener = (outcome: CaseOutcome) => void;
const listeners = new Map<string, Set<Listener>>();
/** The API compares finding ids case-insensitively (FEAT-CAS-01 D12); so do the keys. */
const keyOf = (findingId: string) => findingId.toLowerCase();

/** Subscribes the panel of `findingId`; returns the unsubscribe (an effect cleanup). */
export function subscribeCaseOutcome(findingId: string, listener: Listener): () => void {
  const key = keyOf(findingId);
  const set = listeners.get(key) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
    if (set.size === 0 && listeners.get(key) === set) listeners.delete(key);
  };
}

/** Hands `outcome` to every mounted panel of `findingId`. */
export function publishCaseOutcome(findingId: string, outcome: CaseOutcome): void {
  for (const listener of listeners.get(keyOf(findingId)) ?? []) listener(outcome);
}
