import { Prisma, type PrismaClient } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import {
  type ApprovedPolicyRow,
  localDeliveryDate,
  predictEffectiveMilestones,
  resolveEffectiveSettlementPolicy,
} from '../settlement-policies/effective-settlement-policy';
import { loadApprovedSettlementPolicies } from '../settlement-policies/effective-settlement-policy.repository';
import {
  MAX_ELIGIBILITY_DAYS,
  MAX_HOLIDAYS,
  nextScheduledClose,
} from '../missing-statements/settlement-milestones';
import { evaluateAccountRemittance } from './account-remittance';
import { SettlementThresholdApprovalService } from './settlement-threshold-approval.service';

type CutoffScope = { merchant_id: string; carrier_account_id: string };
type Tx = Prisma.TransactionClient;

const DAY_MS = 86_400_000;
const VN_OFFSET_MS = 7 * 3_600_000;
const MAX_LOOKBACK_DAYS = MAX_ELIGIBILITY_DAYS + 7 * (MAX_HOLIDAYS + 2) + 1;
const COHORT_PAGE_SIZE = 500;
const ACCOUNT_PAGE_SIZE = 30;

export async function lockCutoffAccount(tx: Tx, scope: CutoffScope): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM carrier_accounts
    WHERE merchant_id = ${scope.merchant_id}::uuid AND id = ${scope.carrier_account_id}::uuid
    FOR NO KEY UPDATE`;
  return rows.length === 1;
}

export function isScheduledCutoff(
  policies: readonly ApprovedPolicyRow[],
  account: string,
  cutoff: Date
): boolean {
  const policy = resolveEffectiveSettlementPolicy(policies, account, cutoff);
  return (
    policy.ok &&
    nextScheduledClose(new Date(cutoff.getTime() - 1), policy.terms) === cutoff.getTime()
  );
}

function successor(
  policies: readonly ApprovedPolicyRow[],
  account: string,
  previous: Date
): Date | null {
  const policy = resolveEffectiveSettlementPolicy(policies, account, previous);
  if (!policy.ok) return null;
  const next = nextScheduledClose(previous, policy.terms);
  if (next === null) return null;
  const midnight = Date.parse(`${localDeliveryDate(previous)}T00:00:00Z`) - VN_OFFSET_MS;
  // Every intervening local day must corroborate the successor. A policy gap or a changed
  // schedule that disagrees with the predecessor needs reconciliation before advancing.
  for (let day = midnight + DAY_MS; day <= next; day += DAY_MS) {
    const effective = resolveEffectiveSettlementPolicy(policies, account, new Date(day));
    if (!effective.ok || nextScheduledClose(previous, effective.terms) !== next) return null;
  }
  return new Date(next);
}

type CohortRow = { id: string; cod_amount: bigint; delivered_at: Date | null };
type Member = Prisma.SettlementCutoffMemberCreateManyInput;

async function completeMembership(
  tx: Tx,
  scope: CutoffScope,
  policies: readonly ApprovedPolicyRow[],
  first: Date,
  cutoff: Date
): Promise<Member[] | null> {
  const earliest = new Date(first.getTime() - MAX_LOOKBACK_DAYS * DAY_MS);
  const members: Member[] = [];
  let cursor: string | null = null;
  for (;;) {
    const after: Prisma.Sql =
      cursor === null ? Prisma.empty : Prisma.sql`AND s.id > ${cursor}::uuid`;
    const rows: CohortRow[] = await tx.$queryRaw<CohortRow[]>`
      SELECT s.id, s.cod_amount, delivery.delivered_at
      FROM shipments s
      CROSS JOIN LATERAL (
        SELECT missing_statement_delivery_time(s.id, s.delivered_at) AS delivered_at
      ) delivery
      WHERE s.merchant_id = ${scope.merchant_id}::uuid
        AND s.carrier_account_id = ${scope.carrier_account_id}::uuid
        AND missing_statement_is_delivered(s.id, s.current_status)
        AND (delivery.delivered_at IS NULL OR
          (delivery.delivered_at >= ${earliest} AND delivery.delivered_at < ${cutoff}))
        AND NOT EXISTS (
          SELECT 1 FROM settlement_cutoff_members m
          WHERE m.merchant_id = s.merchant_id AND m.carrier_account_id = s.carrier_account_id
            AND m.shipment_id = s.id
        )
        ${after}
      ORDER BY s.id LIMIT ${COHORT_PAGE_SIZE}`;
    for (const row of rows) {
      const { prediction, policy_version_id } = predictEffectiveMilestones(
        policies,
        scope.carrier_account_id,
        row.delivered_at
      );
      if (!prediction.ok || !policy_version_id) return null;
      const b = Date.parse(prediction.milestones.b);
      // The confirmed source covers earlier cutoffs. A newly ingested member of a cutoff
      // within this chain blocks further carry instead of reopening the locked evidence.
      if (b < first.getTime() || b > cutoff.getTime()) continue;
      if (b < cutoff.getTime()) return null;
      members.push({
        ...scope,
        shipment_id: row.id,
        cutoff,
        policy_version_id,
        eligible_at: new Date(prediction.milestones.a),
        transfer_due_at: new Date(prediction.milestones.c),
        expected_cod_vnd: row.cod_amount,
      });
    }
    if (rows.length < COHORT_PAGE_SIZE) return members;
    cursor = rows.at(-1)!.id;
  }
}

/** Advances the next proved cutoff only. Every producer affecting the cohort takes the same lock. */
export function finalizeNextSettlementCutoff(db: PrismaClient, scope: CutoffScope, now: Date) {
  if (!Number.isFinite(now.getTime())) throw new TypeError('now must be a valid Date');
  return db.$transaction(
    async (tx) => {
      if (!(await lockCutoffAccount(tx, scope))) return null;
      const opening = await tx.settlementOpeningCarry.findFirst({
        where: { ...scope, approved_at: { not: null } },
        select: { first_cutoff: true, opening_carry_vnd: true },
      });
      if (!opening || opening.first_cutoff > now) return null;
      const previous = await tx.settlementCutoff.findFirst({
        where: scope,
        orderBy: { cutoff: 'desc' },
        select: { cutoff: true, closing_carry_vnd: true },
      });
      const policies = await loadApprovedSettlementPolicies(tx, scope.merchant_id, [
        scope.carrier_account_id,
      ]);
      const cutoff = previous
        ? successor(policies, scope.carrier_account_id, previous.cutoff)
        : opening.first_cutoff;
      if (!cutoff || cutoff > now || !isScheduledCutoff(policies, scope.carrier_account_id, cutoff))
        return null;
      const day = localDeliveryDate(cutoff);
      const threshold = await SettlementThresholdApprovalService.effectiveIn(
        tx,
        { merchantId: scope.merchant_id, accounts: { id: scope.carrier_account_id } },
        { carrier_account_id: scope.carrier_account_id, on: new Date(`${day}T00:00:00Z`) }
      );
      if (!threshold) return null;
      const members = await completeMembership(tx, scope, policies, opening.first_cutoff, cutoff);
      if (members === null) return null;
      const openingCarry = previous?.closing_carry_vnd ?? opening.opening_carry_vnd;
      const decision = evaluateAccountRemittance({
        waybill_cod_vnd: members.map((member) => Number(member.expected_cod_vnd)),
        opening_carry_vnd: Number(openingCarry),
        minimum_remittance_vnd: threshold.minimum_remittance_vnd,
      });
      // Insert members before the parent (deferred FK). A committed parent seals membership.
      for (let offset = 0; offset < members.length; offset += COHORT_PAGE_SIZE) {
        await tx.settlementCutoffMember.createMany({
          data: members.slice(offset, offset + COHORT_PAGE_SIZE),
        });
      }
      return tx.settlementCutoff.create({
        data: {
          ...scope,
          cutoff,
          predecessor_cutoff: previous?.cutoff ?? null,
          threshold_version_id: threshold.id,
          minimum_remittance_vnd: BigInt(threshold.minimum_remittance_vnd),
          opening_carry_vnd: openingCarry,
          expected_cod_vnd: BigInt(decision.batch_total_vnd),
          closing_carry_vnd: BigInt(decision.closing_carry_vnd),
          held: decision.outcome === 'CARRY_FORWARD',
        },
      });
    },
    { isolationLevel: 'ReadCommitted', timeout: 30_000 }
  );
}

/** Scheduled system producer. Also visits empty cutoffs and accounts with every member matched. */
export async function advanceSettlementCutoffPage(
  db: PrismaClient,
  now: Date,
  after: CutoffScope | null
) {
  const accounts = await db.settlementOpeningCarry.findMany({
    where: {
      approved_at: { not: null },
      first_cutoff: { lte: now },
      ...(after && {
        OR: [
          { merchant_id: { gt: after.merchant_id } },
          { merchant_id: after.merchant_id, carrier_account_id: { gt: after.carrier_account_id } },
        ],
      }),
    },
    select: { merchant_id: true, carrier_account_id: true },
    orderBy: [{ merchant_id: 'asc' }, { carrier_account_id: 'asc' }],
    take: ACCOUNT_PAGE_SIZE,
  });
  for (const scope of accounts) {
    try {
      await finalizeNextSettlementCutoff(db, scope, now);
    } catch (error) {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Scheduled settlement cutoff failed',
          metadata: { error: (error as object)?.constructor?.name ?? 'unknown' },
        })
      );
    }
  }
  return accounts.length === ACCOUNT_PAGE_SIZE ? accounts.at(-1)! : null;
}
