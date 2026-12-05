import type { Prisma } from '@prisma/client';
import { CanonicalPermissionCode } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { accountScope, loadGrants } from './carrier-account-scope';

export const GRANT_PROFILE = CanonicalPermissionCode.IAM_GRANT_ACTION_PERMISSION;

function denied(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Chỉ chủ cửa hàng hoặc người được ủy quyền');
}

/**
 * FEAT-CAR-03 D-A2-1/2: returns the row filter of accounts this locked actor may re-profile.
 * The built-in owner sees every account. An operations manager needs a merchant custom role
 * holding the live grant plus non-empty warehouse and carrier-account scopes; nothing is cached,
 * so a revoked grant or narrowed scope applies on the next request.
 */
export async function profileScope(
  tx: Prisma.TransactionClient,
  actor: ActorContext,
  permissions: Set<string>
): Promise<Prisma.CarrierAccountWhereInput> {
  if (!permissions.has(GRANT_PROFILE)) denied();
  if (actor.role === 'OWNER' && !actor.customRoleId) return {};
  if (actor.role !== 'OPS_CSKH' || !actor.customRoleId) denied();
  const grants = await loadGrants(tx, actor, permissions, GRANT_PROFILE);
  if (grants.owner || !grants.warehouse_scopes.length || !grants.carrier_account_scopes.length) {
    denied();
  }
  return accountScope(grants);
}
