import { evaluateRecipientSchedule } from '@shipde/contracts';
import { CLAIM_TIME_ZONE } from '../claim-deadlines/claim-deadline';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** The money facts that decide accepted-but-unpaid (D11). */
export interface UnpaidFacts {
  status: string;
  accepted_amount: bigint;
  recovered_amount: bigint;
}

/** D10: whole elapsed 24-hour days, null for a missing time; a clock skew never goes negative. */
export function daysSince(at: Date | null, now: Date): number | null {
  if (at === null) return null;
  return Math.max(0, Math.floor((now.getTime() - at.getTime()) / DAY_MS));
}

/**
 * D11: ACCEPTED and less money received than the carrier accepted. `recovered_amount` is written
 * only when money arrives, so no bank receipt covers the accepted total.
 */
export function isAcceptedUnpaid(claim: UnpaidFacts): boolean {
  return claim.status === 'ACCEPTED' && claim.recovered_amount < claim.accepted_amount;
}

/**
 * D11: the FEAT-COM-09 age-escalation tier (governed `NOTIFICATION_ESCALATION_HOURS`) through the
 * shared schedule calculation; null before the first tier. The tier depends on elapsed hours only,
 * so the claim time zone passed here does not change it.
 */
export function agingTier(
  acceptedAt: Date,
  now: Date,
  escalationHours: readonly number[]
): number | null {
  const eventAgeHours = Math.max(0, (now.getTime() - acceptedAt.getTime()) / HOUR_MS);
  return evaluateRecipientSchedule({
    timezone: CLAIM_TIME_ZONE,
    now,
    digestHourLocal: 0,
    escalationHours,
    claimReminderHours: [],
    eventAgeHours,
  }).escalationTier;
}
