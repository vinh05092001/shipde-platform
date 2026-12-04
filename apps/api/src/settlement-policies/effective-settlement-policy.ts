// FEAT-SET-01 A3: the approved settlement policy version in force for a carrier account on a
// waybill's delivery day, mapped to FEAT-MIS-01 terms and fed to its milestone prediction (D13).
// Pure computation: no database, no clock.
import {
  type MilestonePrediction,
  predictMilestones,
  type SettlementTerms,
} from '../missing-statements/settlement-milestones';

/** Asia/Ho_Chi_Minh is UTC+07:00 all year (no daylight saving), as in FEAT-MIS-01. */
const VN_OFFSET_MS = 7 * 3_600_000;

/** The stored columns the prediction needs (D14: never source or review text). */
export interface ApprovedPolicyRow {
  readonly id: string;
  readonly carrier_account_id: string;
  readonly version: number;
  readonly status: string;
  readonly eligibility_days_after_delivery: number;
  readonly batch_weekdays: readonly number[];
  readonly batch_cutoff_time: string;
  readonly transfer_lag_business_days: number;
  /** PostgreSQL DATE values, returned by Prisma as UTC midnight. */
  readonly holidays: readonly Date[];
  readonly effective_from: Date;
  readonly effective_to: Date | null;
}

export type EffectivePolicyGap =
  | 'NO_DELIVERY_TIME'
  | 'NO_SETTLEMENT_POLICY'
  | 'AMBIGUOUS_SETTLEMENT_POLICY';

export type EffectivePolicyResolution =
  | { readonly ok: true; readonly terms: SettlementTerms }
  | { readonly ok: false; readonly reason_code: EffectivePolicyGap };

export interface EffectiveMilestones {
  readonly policy_version_id: string | null;
  readonly prediction: MilestonePrediction;
}

/** `YYYY-MM-DD` of a PostgreSQL DATE value (UTC midnight), or null for an invalid Date. */
function dateKey(value: Date | null | undefined): string | null {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value.toISOString().slice(0, 10)
    : null;
}

/** The Asia/Ho_Chi_Minh calendar date of an instant, as `YYYY-MM-DD`; null for an invalid Date. */
export function localDeliveryDate(deliveredAt: Date | null): string | null {
  if (!(deliveredAt instanceof Date) || !Number.isFinite(deliveredAt.getTime())) return null;
  return dateKey(new Date(deliveredAt.getTime() + VN_OFFSET_MS));
}

/** Maps a stored version to FEAT-MIS-01 terms; holidays become `YYYY-MM-DD` (invalid stay invalid). */
export function toSettlementTerms(row: ApprovedPolicyRow): SettlementTerms {
  return Object.freeze({
    policy_version_id: row.id,
    eligibility_days_after_delivery: row.eligibility_days_after_delivery,
    batch_weekdays: Object.freeze([...row.batch_weekdays]),
    batch_cutoff_time: row.batch_cutoff_time,
    transfer_lag_business_days: row.transfer_lag_business_days,
    holidays: Object.freeze(row.holidays.map((d) => dateKey(d) ?? 'invalid')),
  });
}

/** True when the inclusive range holds `day`; an unreadable `effective_from` never applies. */
function inForce(row: ApprovedPolicyRow, day: string): boolean {
  const from = dateKey(row.effective_from);
  if (from === null || from > day) return false;
  if (row.effective_to === null) return true;
  const to = dateKey(row.effective_to);
  return to !== null && day <= to;
}

/**
 * D13: the APPROVED version of `carrierAccountId` whose range holds the local delivery date.
 * Rows of other accounts or any other status are ignored. Two versions in force fail closed.
 */
export function resolveEffectiveSettlementPolicy(
  rows: readonly ApprovedPolicyRow[],
  carrierAccountId: string,
  deliveredAt: Date | null
): EffectivePolicyResolution {
  const day = localDeliveryDate(deliveredAt);
  if (day === null) return { ok: false, reason_code: 'NO_DELIVERY_TIME' };
  const account = typeof carrierAccountId === 'string' ? carrierAccountId.toLowerCase() : null;
  const matches = rows.filter(
    (row) =>
      row.carrier_account_id.toLowerCase() === account &&
      row.status === 'APPROVED' &&
      inForce(row, day)
  );
  if (matches.length === 0) return { ok: false, reason_code: 'NO_SETTLEMENT_POLICY' };
  if (matches.length > 1) return { ok: false, reason_code: 'AMBIGUOUS_SETTLEMENT_POLICY' };
  return { ok: true, terms: toSettlementTerms(matches[0]) };
}

/**
 * Milestones A, B and C from the version in force, via FEAT-MIS-01 `predictMilestones`.
 * No version gives NO_SETTLEMENT_POLICY; an ambiguous one gives INVALID_SETTLEMENT_POLICY.
 */
export function predictEffectiveMilestones(
  rows: readonly ApprovedPolicyRow[],
  carrierAccountId: string,
  deliveredAt: Date | null
): EffectiveMilestones {
  const resolved = resolveEffectiveSettlementPolicy(rows, carrierAccountId, deliveredAt);
  if (resolved.ok)
    return {
      policy_version_id: resolved.terms.policy_version_id,
      prediction: predictMilestones(deliveredAt, resolved.terms),
    };
  const reason_code =
    resolved.reason_code === 'AMBIGUOUS_SETTLEMENT_POLICY'
      ? ('INVALID_SETTLEMENT_POLICY' as const)
      : resolved.reason_code;
  return { policy_version_id: null, prediction: { ok: false, reason_code } };
}
