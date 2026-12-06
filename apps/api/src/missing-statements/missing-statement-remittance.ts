import type { Prisma } from '@prisma/client';
import { earliestAffectedCutoff } from '../settlement-thresholds/settlement-cutoff-invalidation';
import type { MissingStatementInput } from './missing-statement-classifier';

export type FrozenRemittance = NonNullable<MissingStatementInput['remittance']>;
type ShipmentKey = { id: string; carrier_account_id: string };

/** Only read evidence for shipments already selected by the caller's tenant and visibility checks. */
export async function readFrozenRemittances(
  tx: Prisma.TransactionClient,
  merchantId: string,
  shipments: readonly ShipmentKey[]
): Promise<Map<string, FrozenRemittance>> {
  if (!shipments.length) return new Map();
  const rows = await tx.settlementCutoffMember.findMany({
    where: {
      merchant_id: merchantId,
      OR: shipments.map(({ id, carrier_account_id }) => ({ shipment_id: id, carrier_account_id })),
    },
    select: {
      shipment_id: true,
      carrier_account_id: true,
      policy_version_id: true,
      cutoff: true,
      eligible_at: true,
      transfer_due_at: true,
      decision: { select: { held: true } },
    },
  });
  const invalidations = new Map<string, Date | null>();
  for (const carrier_account_id of new Set(rows.map((row) => row.carrier_account_id))) {
    invalidations.set(
      carrier_account_id,
      await earliestAffectedCutoff(tx, { merchant_id: merchantId, carrier_account_id })
    );
  }
  return new Map(
    rows.map((row) => [
      row.shipment_id,
      {
        policy_version_id: row.policy_version_id,
        valid_exclusion: row.decision.held,
        invalidated:
          row.cutoff.getTime() >=
          (invalidations.get(row.carrier_account_id)?.getTime() ?? Infinity),
        milestones: {
          a: row.eligible_at.toISOString(),
          b: row.cutoff.toISOString(),
          c: row.transfer_due_at.toISOString(),
        },
      },
    ])
  );
}
