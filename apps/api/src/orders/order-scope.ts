import type { Prisma } from '@prisma/client';
import type { ActorContext } from '../rbac/rbac.dto';

export const ORDER_PERMISSION = 'order:view_create';
/** The tenant-wide grant FEAT-COM-01 search already uses to bypass branch and warehouse scopes. */
const TENANT_WIDE = 'search:tenant_wide';

export type OrderScopes = { tenantWide: boolean; branches: string[]; warehouses: string[] };
type ScopeReader = Pick<Prisma.TransactionClient, 'user'>;

/** Reads the actor's FEAT-RBAC-02 scopes inside the shop. A missing user has no scope at all. */
export async function orderScopes(
  db: ScopeReader,
  actor: ActorContext,
  permissions: Set<string>
): Promise<OrderScopes> {
  const user = await db.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { store_scopes: true, warehouse_scopes: true },
  });
  return {
    tenantWide: Boolean(user) && permissions.has(TENANT_WIDE),
    branches: user?.store_scopes ?? [],
    warehouses: user?.warehouse_scopes ?? [],
  };
}

function allows(granted: string[], id: string | null) {
  const key = id?.toLowerCase();
  return key === undefined || granted.some((g) => g === '*' || g.toLowerCase() === key);
}

/**
 * Same rule as search: every dimension present on the order must be granted, and an order with
 * neither a branch nor a warehouse is visible only to tenant-wide readers. Empty scope denies.
 */
export function orderInScope(
  scopes: OrderScopes,
  row: { branch_id: string | null; warehouse_id: string | null }
) {
  if (scopes.tenantWide) return true;
  if (row.branch_id === null && row.warehouse_id === null) return false;
  return allows(scopes.branches, row.branch_id) && allows(scopes.warehouses, row.warehouse_id);
}
