import { Prisma, type PrismaClient } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import {
  type ApprovedPolicyRow,
  localDeliveryDate,
  resolveEffectiveSettlementPolicy,
} from '../settlement-policies/effective-settlement-policy';
import { loadApprovedSettlementPolicies } from '../settlement-policies/effective-settlement-policy.repository';
import {
  MAX_BATCH_WAIT_DAYS,
  nextScheduledClose,
} from '../missing-statements/settlement-milestones';
import { evaluateAccountRemittance } from './account-remittance';
import { earliestAffectedCutoff, recordCutoffInvalidation } from './settlement-cutoff-invalidation';
import { completeMembership, COHORT_PAGE_SIZE } from './settlement-cutoff-membership';
import { SettlementThresholdApprovalService } from './settlement-threshold-approval.service';

type CutoffScope = { merchant_id: string; carrier_account_id: string };
type Tx = Prisma.TransactionClient;

const DAY_MS = 86_400_000;
const VN_OFFSET_MS = 7 * 3_600_000;
const ACCOUNT_PAGE_SIZE = 30;

export async function lockCutoffAccount(tx: Tx, scope: CutoffScope): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM carrier_accounts
    WHERE merchant_id = ${scope.merchant_id}::uuid AND id = ${scope.carrier_account_id}::uuid
    FOR NO KEY UPDATE`;
  return rows.length === 1;
}

function isScheduledCutoff(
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

export async function isProvenFirstCutoff(
  tx: Tx,
  scope: CutoffScope,
  policies: readonly ApprovedPolicyRow[],
  cutoff: Date
): Promise<boolean> {
  if (isScheduledCutoff(policies, scope.carrier_account_id, cutoff)) return true;
  const membership = await completeMembership(tx, scope, policies, {
    first: cutoff,
    previous: null,
    scheduled: cutoff,
    now: cutoff,
  });
  return Boolean(membership?.members.length);
}

function successor(
  policies: readonly ApprovedPolicyRow[],
  account: string,
  previous: Date
): Date | null {
  const midnight = Date.parse(`${localDeliveryDate(previous)}T00:00:00Z`) - VN_OFFSET_MS;
  const horizon = midnight + MAX_BATCH_WAIT_DAYS * DAY_MS;
  // A calendar close uses the schedule effective on that local date. A gap cannot be skipped.
  for (let day = midnight; day <= horizon; day += DAY_MS) {
    const effective = resolveEffectiveSettlementPolicy(policies, account, new Date(day));
    if (!effective.ok) return null;
    const after = new Date(Math.max(previous.getTime(), day - 1));
    const close = nextScheduledClose(after, effective.terms);
    if (close === null) return null;
    if (close < day + DAY_MS) return new Date(close);
  }
  return null;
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
      if (previous) {
        const affected = await earliestAffectedCutoff(tx, scope);
        if (affected) {
          await recordCutoffInvalidation(tx, scope, affected);
          return null;
        }
      }
      const policies = await loadApprovedSettlementPolicies(tx, scope.merchant_id, [
        scope.carrier_account_id,
      ]);
      const scheduled = previous
        ? successor(policies, scope.carrier_account_id, previous.cutoff)
        : opening.first_cutoff;
      if (!scheduled) return null;
      const membership = await completeMembership(tx, scope, policies, {
        first: opening.first_cutoff,
        previous: previous?.cutoff ?? null,
        scheduled,
        now,
      });
      if (!membership) return null;
      const { cutoff, members } = membership;
      if (
        !previous &&
        !members.length &&
        !isScheduledCutoff(policies, scope.carrier_account_id, cutoff)
      )
        return null;
      const day = localDeliveryDate(cutoff);
      const threshold = await SettlementThresholdApprovalService.effectiveIn(
        tx,
        { merchantId: scope.merchant_id, accounts: { id: scope.carrier_account_id } },
        { carrier_account_id: scope.carrier_account_id, on: new Date(`${day}T00:00:00Z`) }
      );
      if (!threshold) return null;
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
