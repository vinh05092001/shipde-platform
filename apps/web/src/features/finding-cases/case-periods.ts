import type { PeriodsOutcome } from './case-periods-api';

/** FEAT-CAS-04 D2: a settlement period is one calendar month, written `YYYY-MM`. */
export const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Vietnam keeps one fixed offset, UTC+7, with no daylight saving (FEAT-CAS-04 D3). */
const VN_OFFSET_MS = 7 * 3600 * 1000;
/** At most ten years of months are offered; the API decides anyway (D10). */
const MAX_CHOICES = 120;

/** The Vietnam calendar month of an instant. */
export const vnMonth = (at: Date): string =>
  new Date(at.getTime() + VN_OFFSET_MS).toISOString().slice(0, 7);

export function nextMonth(period: string): string {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  if (month === 12) return `${String(year + 1).padStart(4, '0')}-01`;
  return `${period.slice(0, 4)}-${String(month + 1).padStart(2, '0')}`;
}

/**
 * The months the picker offers (D10): A1's window, every month after the origin period up to the
 * month after the current Vietnam month, minus the months already carried, oldest first. Four-digit
 * `YYYY-MM` strings order as the months they name; a fifth year digit ends the walk.
 */
export function periodChoices(origin: string, carried: readonly string[], now: Date): string[] {
  const last = nextMonth(vnMonth(now));
  const taken = new Set(carried);
  const out: string[] = [];
  for (let p = nextMonth(origin); p.length === 7 && p <= last; p = nextMonth(p)) {
    if (!taken.has(p)) out.push(p);
  }
  return out.slice(-MAX_CHOICES);
}

/** The preselected month: the current Vietnam month when offered, else the latest offered one. */
export function defaultChoice(choices: readonly string[], now: Date): string | null {
  const current = vnMonth(now);
  return choices.includes(current) ? current : (choices.at(-1) ?? null);
}

/**
 * What the periods section holds: the read that decides it (null while loading), the month of the
 * carry in flight, and the last carry with its month, shown as a notice.
 */
export interface PeriodsState {
  list: PeriodsOutcome | null;
  carrying: string | null;
  carry: { period: string; outcome: PeriodsOutcome } | null;
}

export const PERIODS_LOADING: PeriodsState = Object.freeze({
  list: null,
  carrying: null,
  carry: null,
});

/** Outcomes that replace the whole section: nothing else can be done there (D13). */
const LOCKING = new Set<PeriodsOutcome['kind']>(['forbidden', 'not-found', 'session', 'replaced']);

/**
 * The state after a carry answer (D13): the periods of a 201/200 replace the list and keep the
 * notice; a locking outcome replaces the section; any other stays under the list as a notice.
 */
export function afterCarry(
  state: PeriodsState,
  period: string,
  outcome: PeriodsOutcome
): PeriodsState {
  if (outcome.kind === 'periods')
    return { list: outcome, carrying: null, carry: { period, outcome } };
  if (LOCKING.has(outcome.kind)) return { list: outcome, carrying: null, carry: null };
  return { ...state, carrying: null, carry: { period, outcome } };
}

/** Carry outcomes whose result is not known, so "Thử lại" resends the same PUT (D4, D13). */
export const carryUnsettled = (state: PeriodsState) =>
  state.carry?.outcome.kind === 'unknown' || state.carry?.outcome.kind === 'conflict';
