import type { Prisma } from '@prisma/client';
import { predictMilestones } from '../missing-statements/settlement-milestones';
import { toSettlementTerms } from '../settlement-policies/effective-settlement-policy';
import { loadApprovedSettlementPolicies } from '../settlement-policies/effective-settlement-policy.repository';
import { findLateCutoff } from './settlement-cutoff-membership';

type Tx = Prisma.TransactionClient;
type Scope = { merchant_id: string; carrier_account_id: string };

export async function earliestAffectedCutoff(tx: Tx, scope: Scope): Promise<Date | null> {
  const [chain] = await tx.$queryRaw<
    { first: Date; through: Date | null; invalid_from: Date | null }[]
  >`
    SELECT opening.first_cutoff AS first, max(cutoff.cutoff) AS through, drift.invalid_from
    FROM settlement_opening_carries opening
    LEFT JOIN settlement_cutoffs cutoff USING (merchant_id, carrier_account_id)
    LEFT JOIN settlement_cutoff_invalidations drift USING (merchant_id, carrier_account_id)
    WHERE opening.merchant_id = ${scope.merchant_id}::uuid
      AND opening.carrier_account_id = ${scope.carrier_account_id}::uuid
    GROUP BY opening.first_cutoff, drift.invalid_from`;
  if (!chain?.through) return null;
  if (chain.invalid_from?.getTime() === chain.first.getTime()) return chain.invalid_from;

  // A changed timestamp that still resolves to the same B preserves the frozen audit evidence.
  const restated = await tx.$queryRaw<
    {
      cutoff: Date;
      policy_version_id: string;
      delivered_at: Date | null;
      changed_membership: boolean;
    }[]
  >`
    SELECT drift.cutoff, drift.policy_version_id, drift.delivered_at, drift.changed_membership
    FROM (
      SELECT member.cutoff, member.policy_version_id, member.delivered_at AS frozen_delivery,
        COALESCE(s.delivered_at, event.occurred_at) AS delivered_at,
        (s.id IS NULL OR s.cod_amount IS DISTINCT FROM member.expected_cod_vnd
          OR CASE
            WHEN event.normalized_status IS NOT NULL THEN event.normalized_status <> 'DELIVERED'
            WHEN s.delivered_at IS NULL THEN TRUE
            ELSE s.current_status <> 'DELIVERED' AND NOT EXISTS (
              SELECT 1 FROM shipment_events
              WHERE shipment_id = s.id AND occurred_at > member.cutoff
            )
          END) AS changed_membership
    FROM settlement_cutoff_members member
    LEFT JOIN shipments s ON s.id = member.shipment_id AND s.merchant_id = member.merchant_id
      AND s.carrier_account_id = member.carrier_account_id
    LEFT JOIN LATERAL (
      SELECT occurred_at, normalized_status
      FROM shipment_events
      WHERE shipment_id = s.id AND occurred_at <= member.cutoff
      ORDER BY occurred_at DESC, received_at DESC, id DESC LIMIT 1
    ) event ON TRUE
    WHERE member.merchant_id = ${scope.merchant_id}::uuid
      AND member.carrier_account_id = ${scope.carrier_account_id}::uuid
    ) drift
    WHERE drift.changed_membership OR (
      drift.frozen_delivery IS NOT NULL AND drift.delivered_at IS DISTINCT FROM drift.frozen_delivery
    )
    ORDER BY drift.cutoff`;

  const policies = await loadApprovedSettlementPolicies(tx, scope.merchant_id, [
    scope.carrier_account_id,
  ]);
  const byId = new Map(policies.map((policy) => [policy.id, policy]));
  const changed = restated.find((member) => {
    if (member.changed_membership) return true;
    const policy = byId.get(member.policy_version_id);
    if (!policy) return true;
    const prediction = predictMilestones(member.delivered_at, toSettlementTerms(policy));
    return !prediction.ok || Date.parse(prediction.milestones.b) !== member.cutoff.getTime();
  });
  const late = await findLateCutoff(tx, scope, policies, chain.first, chain.through);
  return [chain.invalid_from, changed?.cutoff ?? null, late].reduce<Date | null>(
    (earliest, cutoff) => (cutoff && (!earliest || cutoff < earliest) ? cutoff : earliest),
    null
  );
}

/** Account lock held by the finalizer. Preserve the earliest break without editing locked rows. */
export async function recordCutoffInvalidation(tx: Tx, scope: Scope, cutoff: Date) {
  await tx.$executeRaw`
    INSERT INTO settlement_cutoff_invalidations (merchant_id, carrier_account_id, invalid_from)
    VALUES (${scope.merchant_id}::uuid, ${scope.carrier_account_id}::uuid, ${cutoff})
    ON CONFLICT (merchant_id, carrier_account_id) DO UPDATE
      SET invalid_from = LEAST(settlement_cutoff_invalidations.invalid_from, EXCLUDED.invalid_from)`;
}
