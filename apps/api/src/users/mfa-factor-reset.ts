import type { Prisma } from '@prisma/client';

/**
 * FEAT-AUTH-05 factor reset, shared by the tenant admin reset and the platform reset (FEAT-ADM-07):
 * marks the user's ACTIVE and PENDING factors RESET and deletes their recovery codes.
 * Returns the number of factors reset; the caller decides whether zero is an error.
 */
export async function resetMfaFactors(
  tx: Prisma.TransactionClient,
  scope: { user_id: string; merchant_id: string },
  actorUserId: string,
  now: Date
): Promise<number> {
  const factors = await tx.mfaFactor.findMany({
    where: { ...scope, status: { in: ['ACTIVE', 'PENDING'] } },
    select: { id: true },
  });
  if (factors.length === 0) return 0;
  const factorIds = factors.map((factor) => factor.id);
  await tx.mfaFactor.updateMany({
    where: { ...scope, id: { in: factorIds } },
    data: { status: 'RESET', reset_at: now, updated_by: actorUserId },
  });
  await tx.mfaRecoveryCode.deleteMany({ where: { factor_id: { in: factorIds } } });
  return factors.length;
}
