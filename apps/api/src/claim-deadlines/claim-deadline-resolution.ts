import type { CarrierCodeEnum, Prisma } from '@prisma/client';
import { chooseVersion, readTriggers } from './claim-deadline-triggers';

/** CLM-01 D10/D11: a policy qualifies on its own recorded trigger's local Vietnam day. */
export async function readDeadlineChoice(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  shipmentId: string,
  carrier_code: CarrierCodeEnum,
  claim_category: string
) {
  const versions = await tx.claimPolicyVersion.findMany({
    where: { merchant_id, carrier_code, claim_category, status: 'APPROVED' },
    orderBy: { version: 'desc' },
    select: {
      id: true,
      version: true,
      trigger_event: true,
      deadline_days: true,
      evidence_requirements: true,
      effective_from: true,
      effective_to: true,
    },
  });
  if (!versions.length) return { kind: 'NO_APPROVED' } as const;
  return chooseVersion(versions, await readTriggers(tx, merchant_id, shipmentId));
}
