import type { CaseKind, CaseOutcome } from './finding-case-api';

/**
 * What the case panel holds (FEAT-CAS-01 Slice B): the read that decides the panel (null while
 * loading), whether an open is in flight, and the last open outcome shown under the case or the
 * empty state.
 */
export interface PanelState {
  read: CaseOutcome | null;
  opening: boolean;
  open: CaseOutcome | null;
}

export const LOADING: PanelState = Object.freeze({ read: null, opening: false, open: null });

/** Outcomes that replace the whole panel, from a read or an open: nothing else can be done. */
const LOCKING: ReadonlySet<CaseKind> = new Set(['forbidden', 'session', 'replaced']);

export const afterRead = (read: CaseOutcome): PanelState => ({ read, opening: false, open: null });

/**
 * The state after an open answer (D13). A case replaces the read and keeps the outcome for its
 * notice; a locking outcome replaces the panel; anything else stays under the empty state, and an
 * unknown outcome keeps "Thử lại", which resends the same POST (safe by D2).
 */
export function afterOpen(state: PanelState, answer: CaseOutcome): PanelState {
  if (answer.kind === 'case') return { read: answer, opening: false, open: answer };
  if (LOCKING.has(answer.kind)) return afterRead(answer);
  // A POST is never answered CASE_NOT_OPENED by the contract: treat it as unknown.
  const open = answer.kind === 'not-opened' ? { ...answer, kind: 'unknown' as const } : answer;
  return { ...state, opening: false, open };
}

/** Whether the open action is offered: the finding has no case and no open is in flight. */
export const canOpen = (state: PanelState) =>
  state.read?.kind === 'not-opened' && !state.opening && state.open?.kind !== 'not-found';

/** Open outcomes whose outcome is not known, so "Thử lại" resends the open (D13). */
export const openUnsettled = (state: PanelState) =>
  state.open?.kind === 'unknown' || state.open?.kind === 'conflict';
