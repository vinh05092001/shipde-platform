import type { Prisma } from '@prisma/client';
import type { OrderScopes, ScopeGrant } from './order-scope';

type Reader = Pick<Prisma.TransactionClient, 'warehouse' | 'branch'>;
type Kind = 'warehouse' | 'branch';

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

type OriginClause =
  | { NOT: { branch_id: null; warehouse_id: null } }
  | { OR: [{ branch_id: null }, { branch_id: { in: string[] } }] }
  | { OR: [{ warehouse_id: null }, { warehouse_id: { in: string[] } }] };
/** Orders and shipments both store `branch_id` and `warehouse_id`, so this fits either where input. */
export type OriginScopeWhere = { AND?: OriginClause[] };

async function rows(db: Reader, kind: Kind, merchant_id: string, ids: string[]) {
  const args = { where: { merchant_id, id: { in: ids } }, select: { id: true, code: true } };
  return kind === 'warehouse' ? db.warehouse.findMany(args) : db.branch.findMany(args);
}

/**
 * The stored values an order may hold and still resolve to a granted row (`orderOrigin`): the row's id
 * and its code, except a code that equals another shop row's id, because such a value resolves to
 * that other row. `null` means the dimension is wildcarded and any value passes.
 */
export async function storedValues(db: Reader, kind: Kind, merchant_id: string, grant: ScopeGrant) {
  if (grant.all) return null;
  if (grant.ids.length === 0) return [];
  const granted = await rows(db, kind, merchant_id, grant.ids);
  const uuidCodes = granted.map((row) => row.code).filter((code) => UUID.test(code));
  const shadowing = uuidCodes.length ? await rows(db, kind, merchant_id, uuidCodes) : [];
  const shadowed = new Set(shadowing.map((row) => row.id));
  const codes = granted.map((row) => row.code).filter((code) => !shadowed.has(code));
  return [...new Set([...granted.map((row) => row.id), ...codes])];
}

/**
 * `orderInScope` as a database predicate, so scope applies before paging and a page is never short
 * of rows the reader may see. Returns null when nothing is visible (empty scope): the caller answers
 * an empty page without reading orders.
 */
export async function listScopeWhere(
  db: Reader,
  merchant_id: string,
  scopes: OrderScopes
): Promise<OriginScopeWhere | null> {
  if (scopes.tenantWide) return {};
  const branches = await storedValues(db, 'branch', merchant_id, scopes.branches);
  const warehouses = await storedValues(db, 'warehouse', merchant_id, scopes.warehouses);
  if (branches?.length === 0 && warehouses?.length === 0) return null;
  const and: OriginClause[] = [{ NOT: { branch_id: null, warehouse_id: null } }];
  if (branches) and.push({ OR: [{ branch_id: null }, { branch_id: { in: branches } }] });
  if (warehouses) and.push({ OR: [{ warehouse_id: null }, { warehouse_id: { in: warehouses } }] });
  return { AND: and };
}
