// FEAT-MIS-01 A1: the six missing-statement states (BUSINESS-RULES-DECISION-TABLES "Missing
// statement classification"). Pure computation; the caller supplies the clock, the delivered
// waybill facts, the approved effective settlement policy and the account-level exclusion verdict.
import {
  type MilestoneGap,
  type Milestones,
  predictMilestones,
  type SettlementTerms,
} from './settlement-milestones';

export const MISSING_STATEMENT_STATES = [
  'NOT_ELIGIBLE',
  'ELIGIBLE_WAITING_BATCH',
  'BATCH_CLOSED_WAITING_TRANSFER',
  'OVERDUE_MISSING_COD_SUSPECTED',
  'VALID_EXCLUSION',
  'DATA_INCOMPLETE',
] as const;
export type MissingStatementState = (typeof MISSING_STATEMENT_STATES)[number];

export interface MissingStatementInput {
  readonly now: Date;
  readonly delivered_at: Date | null;
  /** Approved settlement policy version effective for the waybill's carrier account, or null. */
  readonly terms: SettlementTerms | null;
  /** True when a carrier statement line for this waybill exists. */
  readonly has_statement_line: boolean;
  /** True only when an account-level threshold/carry-forward rule proves the exclusion (BR-MIS-01). */
  readonly valid_exclusion: boolean;
  /** Frozen cohort evidence, or null when the closed cutoff has no verdict for this shipment. */
  readonly remittance?: {
    readonly milestones: Milestones;
    readonly policy_version_id: string;
    readonly valid_exclusion: boolean;
    readonly invalidated?: boolean;
  } | null;
}

export type MissingStatementResult =
  | {
      readonly state: 'DATA_INCOMPLETE';
      readonly reason_code: MilestoneGap;
      readonly policy_version_id: string | null;
      readonly milestones: null;
    }
  | {
      readonly state: Exclude<MissingStatementState, 'DATA_INCOMPLETE'>;
      readonly reason_code: null;
      readonly policy_version_id: string;
      readonly milestones: Milestones;
    };

/**
 * Classifies one delivered waybill (D5-D7 in FEAT-MIS-01.md). Returns null when a statement line
 * exists: that waybill is not missing and belongs to matching, not to these six states.
 * Order: DATA_INCOMPLETE, NOT_ELIGIBLE (now < A), ELIGIBLE_WAITING_BATCH (now < B),
 * VALID_EXCLUSION (from B), BATCH_CLOSED_WAITING_TRANSFER (now < C), else OVERDUE.
 */
export function classifyMissingStatement(
  input: MissingStatementInput
): MissingStatementResult | null {
  const now = input.now instanceof Date ? input.now.getTime() : Number.NaN;
  if (!Number.isFinite(now)) throw new TypeError('now must be a valid Date');
  if (typeof input.has_statement_line !== 'boolean' || typeof input.valid_exclusion !== 'boolean')
    throw new TypeError('has_statement_line and valid_exclusion must be booleans');
  if (input.has_statement_line) return null;

  const prediction = input.remittance
    ? { ok: true as const, milestones: input.remittance.milestones }
    : predictMilestones(input.delivered_at, input.terms);
  const policyVersionId =
    input.remittance?.policy_version_id ??
    (input.terms &&
    typeof input.terms.policy_version_id === 'string' &&
    input.terms.policy_version_id !== ''
      ? input.terms.policy_version_id
      : null);
  if (!prediction.ok || policyVersionId === null) {
    return Object.freeze({
      state: 'DATA_INCOMPLETE' as const,
      reason_code: prediction.ok ? ('INVALID_SETTLEMENT_POLICY' as const) : prediction.reason_code,
      policy_version_id: policyVersionId,
      milestones: null,
    });
  }

  const { milestones } = prediction;
  if (
    (input.remittance === null || input.remittance?.invalidated) &&
    now >= Date.parse(milestones.b)
  ) {
    return {
      state: 'DATA_INCOMPLETE',
      reason_code: 'NO_LOCKED_REMITTANCE',
      policy_version_id: policyVersionId,
      milestones: null,
    };
  }
  const state =
    now < Date.parse(milestones.a)
      ? 'NOT_ELIGIBLE'
      : now < Date.parse(milestones.b)
        ? 'ELIGIBLE_WAITING_BATCH'
        : (input.remittance?.valid_exclusion ?? input.valid_exclusion)
          ? 'VALID_EXCLUSION'
          : now < Date.parse(milestones.c)
            ? 'BATCH_CLOSED_WAITING_TRANSFER'
            : 'OVERDUE_MISSING_COD_SUSPECTED';
  return Object.freeze({
    state,
    reason_code: null,
    policy_version_id: policyVersionId,
    milestones,
  });
}
