import type { Prisma } from '@prisma/client';
import type { ActorContext } from '../rbac/rbac.dto';
import { warehouseScopeMatch } from '../warehouses/warehouse-list.policy';

/** Read an order (matrix "V"). Finance roles hold only this one. */
export const ORDER_VIEW = 'order:view';
/** Create an order (matrix "A"/"S"); roles holding it also hold ORDER_VIEW. */
export const ORDER_CREATE = 'order:view_create';
/** The tenant-wide grant FEAT-COM-01 search already uses. It widens reads only, never writes. */
const TENANT_WIDE = 'search:tenant_wide';

export type OrderScopes = { tenantWide: boolean; branches: string[]; warehouses: string[] };
type ScopeReader = Pick<Prisma.TransactionClient, 'user' | 'warehouse'>;

/**
 * FEAT-WH-01 grants name a warehouse by UUID or by code. Both resolve to this shop's warehouse ids,
 * with the same matching as the warehouse list, so a W1 grant by code reaches W1's orders.
 */
async function grantedWarehouses(db: ScopeReader, merchant_id: string, grants: string[]) {
  if (grants.includes('*')) return ['*'];
  if (grants.length === 0) return [];
  const rows = await db.warehouse.findMany({
    where: { merchant_id, OR: warehouseScopeMatch(grants) },
    select: { id: true },
    take: grants.length * 2,
  });
  return rows.map((row) => row.id);
}

/**
 * Reads the actor's FEAT-RBAC-02 scopes inside the shop. The system Owner is unscoped, as for carrier
 * accounts; every other user has exactly their grants. A missing user has no scope at all.
 */
export async function orderScopes(
  db: ScopeReader,
  actor: ActorContext,
  permissions: Set<string>
): Promise<OrderScopes> {
  const merchant_id = actor.merchantId;
  const user =
    merchant_id &&
    (await db.user.findFirst({
      where: { id: actor.userId, merchant_id },
      select: { store_scopes: true, warehouse_scopes: true },
    }));
  if (!merchant_id || !user) return { tenantWide: false, branches: [], warehouses: [] };
  if (actor.role === 'OWNER' && !actor.customRoleId)
    return { tenantWide: true, branches: ['*'], warehouses: ['*'] };
  return {
    tenantWide: permissions.has(TENANT_WIDE),
    branches: user.store_scopes,
    warehouses: await grantedWarehouses(db, merchant_id, user.warehouse_scopes),
  };
}

function allows(granted: string[], id: string | null) {
  const key = id?.toLowerCase();
  return key === undefined || granted.some((g) => g === '*' || g.toLowerCase() === key);
}

/**
 * Read rule, as in search: every dimension present on the order must be granted, and an order with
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

/** Write rule: only warehouse (and branch) grants count; tenant-wide search never grants a write. */
export function orderWritable(
  scopes: OrderScopes,
  row: { branch_id: string | null; warehouse_id: string }
) {
  return orderInScope({ ...scopes, tenantWide: false }, row);
}
