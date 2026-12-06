// FEAT-MIS-02 A1: re-evaluate one waybill's missing-statement classification when time, data or
// the settlement policy changes, and decide whether a new history entry is appended (D2-D6 in
// FEAT-MIS-02.md). Pure computation: the caller supplies the latest stored entry and the clock.
import {
  classifyMissingStatement,
  MISSING_STATEMENT_STATES,
  type MissingStatementInput,
  type MissingStatementResult,
} from './missing-statement-classifier';
import type { MilestoneGap } from './settlement-milestones';

/** The six current states plus the two exits recorded only in history. */
export const EVALUATION_OUTCOMES = [
  ...MISSING_STATEMENT_STATES,
  'STATEMENT_RECEIVED',
  'SHIPMENT_NOT_DELIVERED',
] as const;
export type EvaluationOutcome = (typeof EVALUATION_OUTCOMES)[number];

export const REEVALUATION_CAUSES = ['INITIAL', 'TIME', 'DATA', 'POLICY'] as const;
export type ReevaluationCause = (typeof REEVALUATION_CAUSES)[number];

/** One history entry: the result and the facts it was computed from. Instants are ISO UTC. */
export interface EvaluationEntry {
  readonly sequence: number;
  readonly evaluated_at: string;
  readonly outcome: EvaluationOutcome;
  readonly reason_code: MilestoneGap | null;
  readonly policy_version_id: string | null;
  readonly milestone_a: string | null;
  readonly milestone_b: string | null;
  readonly milestone_c: string | null;
  readonly delivered_at: string | null;
  readonly has_statement_line: boolean;
  readonly valid_exclusion: boolean;
  readonly causes: readonly ReevaluationCause[];
}

export type ReevaluationDecision =
  | { readonly kind: 'APPEND'; readonly entry: EvaluationEntry }
  | { readonly kind: 'UNCHANGED' }
  | { readonly kind: 'STALE' };

type Snapshot = Omit<EvaluationEntry, 'sequence' | 'evaluated_at' | 'causes'>;

function iso(value: Date | null): string | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null;
}

function policyId(input: MissingStatementInput): string | null {
  const id = input.terms?.policy_version_id;
  return typeof id === 'string' && id !== '' ? id : null;
}

function outcomeOf(result: MissingStatementResult | null): EvaluationOutcome {
  return result === null ? 'STATEMENT_RECEIVED' : result.state;
}

function snapshot(input: MissingStatementInput): Snapshot {
  const result = classifyMissingStatement(input);
  const m = result?.milestones ?? null;
  return {
    outcome: outcomeOf(result),
    reason_code: result?.reason_code ?? null,
    policy_version_id: input.remittance?.policy_version_id ?? policyId(input),
    milestone_a: m?.a ?? null,
    milestone_b: m?.b ?? null,
    milestone_c: m?.c ?? null,
    delivered_at: iso(input.delivered_at),
    has_statement_line: input.has_statement_line,
    valid_exclusion: input.remittance?.valid_exclusion ?? input.valid_exclusion,
  };
}

const COMPARED = [
  'outcome',
  'reason_code',
  'policy_version_id',
  'milestone_a',
  'milestone_b',
  'milestone_c',
  'delivered_at',
  'has_statement_line',
  'valid_exclusion',
] as const satisfies readonly (keyof Snapshot)[];

/**
 * Decides one re-evaluation (D2-D6). `previous` is the latest stored entry or null.
 * - STALE: the clock is older than the latest entry, so an out-of-order run never rewrites the
 *   order of history.
 * - UNCHANGED: neither the result nor any input fact differs; nothing is appended. This holds for
 *   STATEMENT_RECEIVED too: a fact that changes while the line stays present is appended. A
 *   waybill that already has a statement line and was never tracked is not recorded either.
 * - APPEND: a new entry with sequence + 1 and its causes. Earlier entries are never changed.
 * Causes: DATA when delivery time, statement line or exclusion verdict changed; POLICY when the
 * policy version changed; TIME when the same new facts classify differently at the previous
 * evaluation instant than now.
 */
export function decideReevaluation(
  previous: EvaluationEntry | null,
  input: MissingStatementInput
): ReevaluationDecision {
  const next = snapshot(input); // validates the clock and the flags (TypeError)
  const now = input.now.getTime();
  if (previous === null) {
    if (next.outcome === 'STATEMENT_RECEIVED') return { kind: 'UNCHANGED' };
    return append(next, 1, now, ['INITIAL']);
  }
  const prevAt = Date.parse(previous.evaluated_at);
  if (!Number.isInteger(previous.sequence) || previous.sequence < 1 || !Number.isFinite(prevAt))
    throw new TypeError('previous entry is malformed');
  if (now < prevAt) return { kind: 'STALE' };
  if (previous.outcome === 'SHIPMENT_NOT_DELIVERED')
    return append(next, previous.sequence + 1, now, ['DATA']);
  // Every compared fact is checked, also while the statement line stays present: a corrected
  // delivery time, exclusion verdict or policy version after STATEMENT_RECEIVED is a new entry (D2).
  if (COMPARED.every((key) => next[key] === previous[key])) return { kind: 'UNCHANGED' };

  const causes: ReevaluationCause[] = [];
  const thenOutcome = outcomeOf(classifyMissingStatement({ ...input, now: new Date(prevAt) }));
  if (thenOutcome !== next.outcome) causes.push('TIME');
  if (
    next.delivered_at !== previous.delivered_at ||
    next.has_statement_line !== previous.has_statement_line ||
    next.valid_exclusion !== previous.valid_exclusion
  )
    causes.push('DATA');
  if (next.policy_version_id !== previous.policy_version_id) causes.push('POLICY');
  // Same facts and same outcome at both instants, yet a different result: only a change of the
  // policy content under one version id can do that, which FEAT-SET-01 forbids; record it as POLICY.
  if (causes.length === 0) causes.push('POLICY');
  return append(next, previous.sequence + 1, now, causes);
}

function append(
  next: Snapshot,
  sequence: number,
  now: number,
  causes: ReevaluationCause[]
): ReevaluationDecision {
  const entry: EvaluationEntry = Object.freeze({
    sequence,
    evaluated_at: new Date(now).toISOString(),
    ...next,
    causes: Object.freeze([...causes]),
  });
  return Object.freeze({ kind: 'APPEND' as const, entry });
}
