import type { ClaimDeadline } from '@shipde/contracts';

/**
 * FEAT-CLM-01 D3: claim deadlines are counted in Viet Nam local days. Asia/Ho_Chi_Minh has been
 * UTC+07:00 without daylight saving since 1975, so a fixed offset is exact for every accepted
 * instant (2000 onwards); the golden spec checks each example against the platform zone database.
 */
export const CLAIM_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 2000-01-01T00:00:00+07:00: earlier instants are refused as implausible carrier events. */
const EARLIEST_MS = Date.UTC(2000, 0, 1) - OFFSET_MS;

const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:(Z)|([+-])(\d{2}):(\d{2}))$/i;

/**
 * A strict RFC 3339 date-time with an explicit offset, on a real calendar day (2026-02-30 is
 * refused, not rolled over), seconds below 60 and an offset below 24 hours. A fraction finer than
 * a millisecond is cut, never rounded, so an instant never moves to the next local day; RFC 3339
 * sets no limit on the fraction's length, so neither does this parser (review mq1).
 */
export function parseInstant(value: unknown): Date | null {
  const m = typeof value === 'string' ? RFC3339.exec(value) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const ms = Number((m[7] ?? '').slice(0, 3).padEnd(3, '0'));
  const [oh, om] = m[8] ? [0, 0] : [Number(m[10]), Number(m[11])];
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59 || oh > 23 || om > 59) return null;
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d)
    return null;
  const offset = (m[9] === '-' ? -1 : 1) * (oh * 60 + om) * 60 * 1000;
  const at = Date.UTC(y, mo - 1, d, h, mi, s, ms) - offset;
  return at >= EARLIEST_MS ? new Date(at) : null;
}

/** The Asia/Ho_Chi_Minh calendar day (YYYY-MM-DD) holding the instant. */
export function localDate(instant: Date): string {
  return new Date(instant.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** A local day as the UTC-midnight Date that PostgreSQL DATE columns map to. */
export function dayValue(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

/** D4: the trigger day is day 0; the claim may be filed until the end of local day N. */
export function computeDeadline(triggerAt: Date, days: number) {
  const trigger = localDate(triggerAt);
  const last = new Date(dayValue(trigger).getTime() + days * DAY_MS);
  return {
    trigger_local_date: trigger,
    deadline_local_date: last.toISOString().slice(0, 10),
    deadline_at: new Date(last.getTime() + DAY_MS - 1 - OFFSET_MS).toISOString(),
  };
}

/** Both effective bounds are inclusive local days; an open end never closes. */
export function coversDay(
  policy: { effective_from: Date; effective_to: Date | null },
  day: string
): boolean {
  const value = dayValue(day).getTime();
  return (
    policy.effective_from.getTime() <= value &&
    (policy.effective_to === null || policy.effective_to.getTime() >= value)
  );
}

/** The approved version fields a deadline is computed from and answered with. */
export type DeadlinePolicy = {
  id: string;
  version: number;
  deadline_days: number;
  evidence_requirements: string[];
  effective_from: Date;
  effective_to: Date | null;
};

const isoDay = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** The contract's `ClaimDeadline` for one trigger instant and its approved version (A1 and A2). */
export function deadlineView(
  input: {
    carrier_code: string;
    claim_category: string;
    trigger_event: string;
    trigger_occurred_at: Date;
  },
  policy: DeadlinePolicy
): ClaimDeadline {
  return {
    carrier_code: input.carrier_code,
    claim_category: input.claim_category,
    trigger_event: input.trigger_event,
    trigger_occurred_at: input.trigger_occurred_at.toISOString(),
    time_zone: CLAIM_TIME_ZONE,
    deadline_days: policy.deadline_days,
    ...computeDeadline(input.trigger_occurred_at, policy.deadline_days),
    evidence_requirements: policy.evidence_requirements,
    policy: {
      id: policy.id,
      version: policy.version,
      effective_from: isoDay(policy.effective_from) as string,
      effective_to: isoDay(policy.effective_to),
    },
  } as ClaimDeadline;
}
