import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope, type Grants } from '../carrier-accounts/carrier-account-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';

/** The caller as one locked snapshot: tenant, author and the carrier accounts it may touch. */
export interface PolicyScope {
  merchantId: string;
  userId: string;
  /** Row filter for `carrier_accounts`, already bound to the session tenant (D5). */
  accounts: Prisma.CarrierAccountWhereInput;
}

export function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền với chính sách đối soát');
}

/**
 * D5: the permission, the tenant and the carrier-account grants come from one snapshot. The actor,
 * its role and role permissions are locked by `lockAndAuthorizeActor`, and the scopes are read from
 * the same locked user row, so a concurrent role or membership change cannot be combined half-old,
 * half-new. Grants follow FEAT-CAR-02: owners see every account, everyone else only the accounts
 * inside their carrier-account and warehouse scopes.
 */
export async function authorizePolicyActor(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  permission: string
): Promise<PolicyScope> {
  const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
  const merchantId = actorSnapshot.merchantId;
  const userId = actorSnapshot.userId;
  if (!merchantId || !userId || actorSnapshot.role === 'PLATFORM_ADMIN') forbidden();
  if (!permSet.has(permission)) forbidden();
  const user = await tx.user.findFirst({
    where: { id: userId, merchant_id: merchantId },
    select: {
      role: true,
      custom_role_id: true,
      store_scopes: true,
      warehouse_scopes: true,
      carrier_account_scopes: true,
    },
  });
  if (!user) forbidden();
  const { role, custom_role_id, ...scopes } = user;
  const grants: Grants = { owner: role === 'OWNER' && !custom_role_id, ...scopes };
  return {
    merchantId,
    userId,
    accounts: { AND: [{ merchant_id: merchantId }, accountScope(grants)] },
  };
}
