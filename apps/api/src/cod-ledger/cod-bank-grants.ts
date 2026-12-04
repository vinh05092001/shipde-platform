import type { Prisma } from '@prisma/client';
import { grantedAccounts } from '../bank-allocations/allocation-scope';
import type { ActorContext } from '../rbac/rbac.dto';

/** D16: which of a set of carrier accounts lie inside the caller's carrier account grants. */
export type Granted = (accountIds: string[]) => Promise<Set<string>>;

/**
 * D16 (FEAT-COD-01), shared with FEAT-DASH-04 D10: the caller's carrier account grants
 * (FEAT-BNK-03 D4), resolved per set of accounts of the session shop inside the given snapshot.
 */
export async function accountGrants(
  tx: Prisma.TransactionClient,
  actor: ActorContext
): Promise<Granted> {
  const scope = await grantedAccounts(tx, {
    ...actor,
    merchantId: actor.merchantId,
    userId: actor.userId as string,
  });
  return async (accountIds) => {
    if (!scope || accountIds.length === 0) return new Set();
    const rows = await tx.carrierAccount.findMany({
      where: {
        AND: [{ merchant_id: actor.merchantId, id: { in: [...new Set(accountIds)] } }, scope],
      },
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  };
}
