// FEAT-MIS-02 A2: one scheduled pass that re-evaluates delivered waybills into the append-only
// history (D9-D12 in FEAT-MIS-02.md). Facts come from storage only: the statement-line rule of
// FEAT-MIS-01 D10, the approved policy version in force (FEAT-SET-01 D13) and, under the A1 row
// lock, the delivery time.
import { Prisma, type PrismaClient } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import {
  type ApprovedPolicyRow,
  resolveEffectiveSettlementPolicy,
} from '../settlement-policies/effective-settlement-policy';
import { loadApprovedSettlementPolicies } from '../settlement-policies/effective-settlement-policy.repository';
import { isUuid } from '../settlement-policies/settlement-policy-input';
import { reevaluateMissingStatement } from './missing-statement-history';
import type { SettlementTerms } from './settlement-milestones';

/** D10: at most this many candidates per batch. */
export const SWEEP_BATCH_LIMIT = 200;

/** Keyset position: the last candidate of the previous batch. */
export interface SweepCursor {
  readonly merchant_id: string;
  readonly shipment_id: string;
}

/** D12: narrows a sweep to one shop, optionally one carrier account or shipment. */
export interface SweepScope {
  readonly merchant_id: string;
  readonly carrier_account_id?: string;
  readonly shipment_id?: string;
}

export interface SweepCandidate {
  readonly merchant_id: string;
  readonly shipment_id: string;
  readonly carrier_account_id: string;
  readonly delivered_at: Date | null;
  readonly has_statement_line: boolean;
}

export interface SweepBatchResult {
  appended: number;
  /** UNCHANGED, STALE or NOT_FOUND (a shipment deleted since the read): nothing appended. */
  unchanged: number;
  failed: number;
  /** Where the next batch starts; null when this batch was short (the sweep wraps). */
  next: SweepCursor | null;
}

type RawReader = Pick<PrismaClient, '$queryRaw'>;

/**
 * D11: two approved versions in force for one delivery day. A version id of '' makes the A1
 * classifier answer DATA_INCOMPLETE INVALID_SETTLEMENT_POLICY with no version id, exactly what
 * the FEAT-MIS-01 list shows for that waybill, and never a guessed version.
 */
const AMBIGUOUS_POLICY: SettlementTerms = Object.freeze({
  policy_version_id: '',
  eligibility_days_after_delivery: 0,
  batch_weekdays: Object.freeze([1]),
  batch_cutoff_time: '00:00',
  transfer_lag_business_days: 0,
  holidays: Object.freeze([]),
});

function checkIds(...values: (string | undefined)[]) {
  for (const value of values)
    if (value !== undefined && (typeof value !== 'string' || !isUuid(value)))
      throw new TypeError('sweep ids must be UUIDs');
}

/**
 * D10: DELIVERED waybills with a missing or newly arrived line, plus previously tracked exits
 * for reconciliation, after `after` in (merchant_id, shipment_id) order.
 * The cursor bound and the order use the native uuid columns, so the unique (merchant_id, id)
 * index serves both and the scan stops at the limit instead of sorting every later row.
 */
export function sweepCandidatesSql(
  after: SweepCursor | null,
  scope: SweepScope | null,
  limit: number
): Prisma.Sql {
  checkIds(
    after?.merchant_id,
    after?.shipment_id,
    scope?.merchant_id,
    scope?.carrier_account_id,
    scope?.shipment_id
  );
  if (!Number.isInteger(limit) || limit < 1 || limit > SWEEP_BATCH_LIMIT)
    throw new TypeError('limit is out of range');
  const cursor = after
    ? Prisma.sql`AND (s.merchant_id, s.id) > (${after.merchant_id}::uuid, ${after.shipment_id}::uuid)`
    : Prisma.empty;
  const shop = scope ? Prisma.sql`AND s.merchant_id = ${scope.merchant_id}::uuid` : Prisma.empty;
  const account =
    scope?.carrier_account_id === undefined
      ? Prisma.empty
      : Prisma.sql`AND s.carrier_account_id = ${scope.carrier_account_id}::uuid`;
  const shipment = scope?.shipment_id
    ? Prisma.sql`AND s.id = ${scope.shipment_id}::uuid`
    : Prisma.empty;
  return Prisma.sql`
    SELECT c.merchant_id, c.shipment_id, c.carrier_account_id, c.delivered_at, c.has_statement_line
    FROM (
      SELECT s.merchant_id AS merchant_key, s.id AS shipment_key,
             s.merchant_id::text AS merchant_id, s.id::text AS shipment_id,
             s.carrier_account_id::text AS carrier_account_id, s.delivered_at,
             missing_statement_is_delivered(s.id, s.current_status) AS is_delivered,
             (EXISTS (
                SELECT 1 FROM waybill_match_results r
                WHERE r.merchant_id = s.merchant_id AND r.shipment_id = s.id AND r.status = 'MATCHED')
              OR EXISTS (
                SELECT 1 FROM carrier_statement_line_matches l
                WHERE l.merchant_id = s.merchant_id AND l.shipment_id = s.id AND l.status = 'LINKED')
             ) AS has_statement_line,
             (SELECT e.outcome FROM missing_statement_evaluations e
              WHERE e.merchant_id = s.merchant_id AND e.shipment_id = s.id
              ORDER BY e.sequence DESC LIMIT 1) AS last_outcome
      FROM shipments s
      WHERE TRUE
        ${shop}
        ${account}
        ${shipment}
        ${cursor}
    ) c
    WHERE (c.is_delivered AND (NOT c.has_statement_line OR c.last_outcome <> 'STATEMENT_RECEIVED'))
       OR (NOT c.is_delivered AND c.last_outcome <> 'SHIPMENT_NOT_DELIVERED')
    ORDER BY c.merchant_key, c.shipment_key
    LIMIT ${limit}`;
}

export async function readSweepCandidates(
  db: RawReader,
  after: SweepCursor | null,
  scope: SweepScope | null,
  limit = SWEEP_BATCH_LIMIT
): Promise<SweepCandidate[]> {
  return db.$queryRaw<SweepCandidate[]>(sweepCandidatesSql(after, scope, limit));
}

/** D11: the terms of the version in force on the delivery day, null for none, ambiguous marker. */
export function termsFor(
  policies: readonly ApprovedPolicyRow[],
  candidate: SweepCandidate
): SettlementTerms | null {
  const resolved = resolveEffectiveSettlementPolicy(
    policies,
    candidate.carrier_account_id,
    candidate.delivered_at
  );
  if (resolved.ok) return resolved.terms;
  return resolved.reason_code === 'AMBIGUOUS_SETTLEMENT_POLICY' ? AMBIGUOUS_POLICY : null;
}

/**
 * One batch (D10-D12): reads candidates after `after`, loads each shop's approved policies for
 * that shop's accounts only, and re-evaluates every candidate in its own A1 transaction at `now`.
 * A failing candidate is counted and never stops the others.
 */
export async function sweepMissingStatements(
  db: PrismaClient,
  options: {
    now: Date;
    after?: SweepCursor | null;
    scope?: SweepScope | null;
    limit?: number;
  }
): Promise<SweepBatchResult> {
  const { now, after = null, scope = null, limit = SWEEP_BATCH_LIMIT } = options;
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw new TypeError('now must be a valid Date');
  const candidates = await readSweepCandidates(db, after, scope, limit);
  const result: SweepBatchResult = { appended: 0, unchanged: 0, failed: 0, next: null };
  const byShop = new Map<string, SweepCandidate[]>();
  for (const c of candidates) byShop.set(c.merchant_id, [...(byShop.get(c.merchant_id) ?? []), c]);
  for (const [merchantId, rows] of byShop) {
    let policies: ApprovedPolicyRow[];
    try {
      const accounts = [...new Set(rows.map((r) => r.carrier_account_id))];
      policies = await loadApprovedSettlementPolicies(db, merchantId, accounts);
    } catch {
      result.failed += rows.length;
      continue;
    }
    for (const c of rows) {
      try {
        const outcome = await reevaluateMissingStatement(db, {
          merchant_id: c.merchant_id,
          shipment_id: c.shipment_id,
          now,
          terms: null,
          resolveTerms: (carrier_account_id, delivered_at) =>
            termsFor(policies, { ...c, carrier_account_id, delivered_at }),
          has_statement_line: c.has_statement_line,
          valid_exclusion: false,
        });
        if (outcome.status === 'APPENDED') result.appended += 1;
        else result.unchanged += 1;
      } catch {
        result.failed += 1;
      }
    }
  }
  const last = candidates.at(-1);
  if (candidates.length === limit && last)
    result.next = { merchant_id: last.merchant_id, shipment_id: last.shipment_id };
  return result;
}

/** Start one scoped batch after a source transaction commits. The scheduled sweep covers retries
 * and accounts with more candidates than fit in the immediate batch. */
export async function sweepMissingStatementsAfterCommit(
  db: PrismaClient,
  scope: SweepScope & { readonly carrier_account_id: string }
): Promise<void> {
  try {
    const { failed } = await sweepMissingStatements(db, { now: new Date(), scope });
    if (failed) {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Scoped missing statement sweep skipped waybills',
          metadata: { failed },
        })
      );
    }
  } catch {
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Scoped missing statement sweep failed',
      })
    );
  }
}
