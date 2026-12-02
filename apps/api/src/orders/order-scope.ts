import type { Prisma } from '@prisma/client';
import type { ActorContext } from '../rbac/rbac.dto';
import { warehouseScopeMatch } from '../warehouses/warehouse-list.policy';

/** Read an order (matrix "V"). Finance roles hold only this one. */
export const ORDER_VIEW = 'order:view';
/** Create an order (matrix "A"/"S"); roles holding it also hold ORDER_VIEW. */
export const ORDER_CREATE = 'order:view_create';
/** The tenant-wide grant FEAT-COM-01 search already uses. It widens reads only, never writes. */
const TENANT_WIDE = 'search:tenant_wide';

/**
 * One scope dimension. `ids` holds canonical lowercase UUIDs, compared only with canonical UUID values;
 * `codes` holds every grant entry and matched row code, compared exactly, as `hasWarehouseAccess` does.
 */
export type ScopeGrant = { all: boolean; ids: string[]; codes: string[] };
export type OrderScopes = { tenantWide: boolean; branches: ScopeGrant; warehouses: ScopeGrant };
type ScopeReader = Pick<Prisma.TransactionClient, 'user' | 'warehouse' | 'branch'>;
type Row = { id: string; code: string };

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const NONE: ScopeGrant = { all: false, ids: [], codes: [] };
const ALL: ScopeGrant = { all: true, ids: [], codes: [] };

/** A grant reaches each matched row by its id and by its code; nothing is compared case-insensitively. */
function grantOf(grants: string[], rows: Row[]): ScopeGrant {
  const ids = [...grants.filter((g) => UUID.test(g)), ...rows.map((row) => row.id)];
  const codes = [...grants, ...rows.map((row) => row.code)];
  return { all: false, ids: [...new Set(ids)], codes: [...new Set(codes)] };
}

/**
 * FEAT-WH-01 and FEAT-RBAC-02 grants name a warehouse or branch by UUID or by code, and an order may
 * store either form. Rows are matched with the warehouse access policy (`warehouseScopeMatch`).
 */
async function grantedWarehouses(db: ScopeReader, merchant_id: string, grants: string[]) {
  if (grants.includes('*')) return ALL;
  if (grants.length === 0) return NONE;
  const rows = await db.warehouse.findMany({
    where: { merchant_id, OR: warehouseScopeMatch(grants) },
    select: { id: true, code: true },
    take: grants.length * 2,
  });
  return grantOf(grants, rows);
}

async function grantedBranches(db: ScopeReader, merchant_id: string, grants: string[]) {
  if (grants.includes('*')) return ALL;
  if (grants.length === 0) return NONE;
  const ids = grants.filter((g) => UUID.test(g));
  const rows = await db.branch.findMany({
    where: {
      merchant_id,
      OR: [...(ids.length ? [{ id: { in: ids } }] : []), { code: { in: grants } }],
    },
    select: { id: true, code: true },
    take: grants.length * 2,
  });
  return grantOf(grants, rows);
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
  if (!merchant_id || !user) return { tenantWide: false, branches: NONE, warehouses: NONE };
  if (actor.role === 'OWNER' && !actor.customRoleId)
    return { tenantWide: true, branches: ALL, warehouses: ALL };
  return {
    tenantWide: permissions.has(TENANT_WIDE),
    branches: await grantedBranches(db, merchant_id, user.store_scopes),
    warehouses: await grantedWarehouses(db, merchant_id, user.warehouse_scopes),
  };
}

function allows(grant: ScopeGrant, value: string | null) {
  if (value === null || grant.all) return true;
  return (UUID.test(value) && grant.ids.includes(value)) || grant.codes.includes(value);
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
