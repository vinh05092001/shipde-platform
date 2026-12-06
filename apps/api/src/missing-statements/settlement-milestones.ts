// FEAT-MIS-01 A1: predict settlement milestones A, B and C from one approved settlement policy
// version (BUSINESS-RULES-DECISION-TABLES "Missing statement classification"). Pure computation:
// no database, no clock, no network. The term shape mirrors FEAT-SET-01 D3.

const DAY_MS = 86_400_000;
/** Asia/Ho_Chi_Minh is UTC+07:00 all year (no daylight saving), so a fixed offset is exact. */
const VN_OFFSET_MS = 7 * 3_600_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const MAX_ELIGIBILITY_DAYS = 90;
export const MAX_TRANSFER_LAG_BUSINESS_DAYS = 30;
export const MAX_HOLIDAYS = 60;
/** Even a single weekly close can be skipped at most once per holiday. */
export const MAX_BATCH_WAIT_DAYS = 7 * (MAX_HOLIDAYS + 1);

/** One approved, effective settlement policy version as FEAT-SET-01 stores it (D3). */
export interface SettlementTerms {
  readonly policy_version_id: string;
  /** Whole calendar days after delivery, 0..90. */
  readonly eligibility_days_after_delivery: number;
  /** ISO weekdays (1 = Monday .. 7 = Sunday) on which the carrier closes a batch. */
  readonly batch_weekdays: readonly number[];
  /** Batch close time HH:MM in Asia/Ho_Chi_Minh. */
  readonly batch_cutoff_time: string;
  /** Whole business days after the batch close day, 0..30. */
  readonly transfer_lag_business_days: number;
  /** Calendar dates YYYY-MM-DD (Asia/Ho_Chi_Minh) on which no batch closes and no business is done. */
  readonly holidays: readonly string[];
}

export interface Milestones {
  /** A: the waybill becomes eligible for settlement. */
  readonly a: string;
  /** B: the first batch close strictly after A. */
  readonly b: string;
  /** C: end of the expected carrier transfer day; from here a missing line is overdue. */
  readonly c: string;
}

export type MilestoneGap =
  | 'NO_DELIVERY_TIME'
  | 'NO_SETTLEMENT_POLICY'
  | 'INVALID_SETTLEMENT_POLICY'
  | 'NO_BATCH_CLOSE'
  | 'NO_LOCKED_REMITTANCE';

export type MilestonePrediction =
  | { readonly ok: true; readonly milestones: Milestones }
  | { readonly ok: false; readonly reason_code: MilestoneGap };

/** Local (Asia/Ho_Chi_Minh) day number: whole days since 1970-01-01 local. */
function localDay(ms: number): number {
  return Math.floor((ms + VN_OFFSET_MS) / DAY_MS);
}

/** Instant at which local day `day` starts, plus `minutes` of local clock time. */
function localInstant(day: number, minutes = 0): number {
  return day * DAY_MS + minutes * 60_000 - VN_OFFSET_MS;
}

/** ISO weekday of a local day number; 1970-01-01 was a Thursday (4). */
function isoWeekday(day: number): number {
  return ((((day + 3) % 7) + 7) % 7) + 1;
}

/** Day number of a real calendar date, or null (rejects 2026-02-30 by round trip). */
function dayOf(value: unknown): number | null {
  if (typeof value !== 'string' || !DATE.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) return null;
  return ms / DAY_MS;
}

function intIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

interface ParsedTerms {
  eligibilityDays: number;
  weekdays: Set<number>;
  cutoffMinutes: number;
  lag: number;
  holidays: Set<number>;
}

/**
 * Reads every own index 0..length-1 into a dense copy, so a hole becomes `undefined` and fails the
 * element check (every()/map()/some() skip holes, while new Set() counts them). A hole is never
 * filled from an inherited index. Null if not a plain array (prototype other than
 * Array.prototype) or longer than `max`.
 */
function denseArray(value: unknown, max: number): unknown[] | null {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > max
  )
    return null;
  return Array.from({ length: value.length }, (_, i) =>
    Object.hasOwn(value, i) ? value[i] : undefined
  );
}

/** Fails closed: any value outside the FEAT-SET-01 D3 shape makes the policy unusable. */
function parseTerms(terms: SettlementTerms): ParsedTerms | null {
  const weekdays = denseArray(terms.batch_weekdays, 7);
  const holidays = denseArray(terms.holidays, MAX_HOLIDAYS);
  if (
    !intIn(terms.eligibility_days_after_delivery, 0, MAX_ELIGIBILITY_DAYS) ||
    !intIn(terms.transfer_lag_business_days, 0, MAX_TRANSFER_LAG_BUSINESS_DAYS) ||
    weekdays === null ||
    weekdays.length === 0 ||
    !weekdays.every((d) => intIn(d, 1, 7)) ||
    new Set(weekdays).size !== weekdays.length ||
    typeof terms.batch_cutoff_time !== 'string' ||
    !TIME.test(terms.batch_cutoff_time) ||
    holidays === null
  )
    return null;
  const holidayDays = holidays.map(dayOf);
  if (holidayDays.some((d) => d === null) || new Set(holidayDays).size !== holidayDays.length)
    return null;
  const [hh, mm] = terms.batch_cutoff_time.split(':').map(Number);
  return {
    eligibilityDays: terms.eligibility_days_after_delivery,
    weekdays: new Set(weekdays as number[]),
    cutoffMinutes: hh * 60 + mm,
    lag: terms.transfer_lag_business_days,
    holidays: new Set(holidayDays as number[]),
  };
}

function isBusinessDay(day: number, holidays: Set<number>): boolean {
  return isoWeekday(day) <= 5 && !holidays.has(day);
}

/**
 * Predicts A, B and C for one delivered waybill (D2-D4 in FEAT-MIS-01.md).
 * A = delivery + N calendar days; B = first non-holiday batch close strictly after A;
 * C = start of the local day after the transfer day, which is the B day moved forward by the
 * transfer lag in business days (Monday-Friday, not a listed holiday).
 */
export function predictMilestones(
  deliveredAt: Date | null,
  terms: SettlementTerms | null
): MilestonePrediction {
  const delivered = deliveredAt instanceof Date ? deliveredAt.getTime() : Number.NaN;
  if (!Number.isFinite(delivered)) return { ok: false, reason_code: 'NO_DELIVERY_TIME' };
  if (!terms) return { ok: false, reason_code: 'NO_SETTLEMENT_POLICY' };
  const parsed = parseTerms(terms);
  if (!parsed) return { ok: false, reason_code: 'INVALID_SETTLEMENT_POLICY' };

  const a = delivered + parsed.eligibilityDays * DAY_MS;
  const b = nextClose(a, parsed);
  if (b === null) return { ok: false, reason_code: 'NO_BATCH_CLOSE' };

  let transferDay = localDay(b);
  for (let counted = 0; counted < parsed.lag; ) {
    transferDay += 1;
    if (isBusinessDay(transferDay, parsed.holidays)) counted += 1;
  }
  const c = localInstant(transferDay + 1);
  if (![a, b, c].every((ms) => Number.isFinite(new Date(ms).getTime())))
    return { ok: false, reason_code: 'NO_BATCH_CLOSE' };
  return Object.freeze({
    ok: true as const,
    milestones: Object.freeze({
      a: new Date(a).toISOString(),
      b: new Date(b).toISOString(),
      c: new Date(c).toISOString(),
    }),
  });
}

/** Scheduled close following an instant. The delivery eligibility offset applies only to waybills. */
export function nextScheduledClose(after: Date, terms: SettlementTerms): number | null {
  const parsed = parseTerms(terms);
  return parsed && Number.isFinite(after.getTime()) ? nextClose(after.getTime(), parsed) : null;
}

function nextClose(a: number, parsed: ParsedTerms): number | null {
  // Each batch weekday occurs once a week; at most one per holiday is lost, so H + 2 weeks always
  // holds a close. The bound only guards the loop.
  const horizon = localDay(a) + 7 * (parsed.holidays.size + 2);
  for (let day = localDay(a); day <= horizon; day += 1) {
    const close = localInstant(day, parsed.cutoffMinutes);
    if (close > a && parsed.weekdays.has(isoWeekday(day)) && !parsed.holidays.has(day))
      return close;
  }
  return null;
}
