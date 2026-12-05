import type { Prisma } from '@prisma/client';
import type { OrderScopes, ScopeGrant } from '../orders/order-scope';

type RowReader = Pick<Prisma.TransactionClient, 'warehouse' | 'branch'>;
type Kind = 'warehouse' | 'branch';

/** The same lowercase UUID test `order-scope.ts` uses to decide whether a reference names an id. */
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

/**
 * D5: the stored references (row id or code) that `orderOrigin` resolves to a granted row. A UUID
 * names the row with that id first and anything else its code, so a granted row's code is kept only
 * when it is not also the id of another, ungranted row of this shop. `null` allows every value; an
 * empty array allows none (empty scope denies).
 */
export async function grantedRefs(
  db: RowReader,
  kind: Kind,
  merchant_id: string,
  grant: ScopeGrant
): Promise<string[] | null> {
  if (grant.all) return null;
  if (grant.ids.length === 0) return [];
  const find = (ids: string[]) => {
    const args = { where: { merchant_id, id: { in: ids } }, select: { id: true, code: true } };
    return kind === 'warehouse' ? db.warehouse.findMany(args) : db.branch.findMany(args);
  };
  const rows = await find(grant.ids);
  const uuidCodes = rows.map((row) => row.code).filter((code) => UUID.test(code));
  const shadowed = new Set(uuidCodes.length ? (await find(uuidCodes)).map((row) => row.id) : []);
  const granted = new Set(grant.ids);
  const codes = rows
    .map((row) => row.code)
    .filter((code) => !shadowed.has(code) || granted.has(code));
  return [...new Set([...grant.ids, ...codes])];
}

function dimension(field: 'warehouse_id' | 'branch_id', refs: string[] | null) {
  if (refs === null) return {};
  return { OR: [{ [field]: null }, { [field]: { in: refs } }] };
}

/**
 * D5, the merged order read rule (`orderInScope`) as a query on the shipment's own branch and
 * warehouse: tenant-wide readers see every shipment of the shop; anyone else needs every present
 * dimension granted, and a shipment naming neither is visible tenant-wide only.
 */
export async function shipmentScopeWhere(
  db: RowReader,
  merchant_id: string,
  scopes: OrderScopes
): Promise<Prisma.ShipmentWhereInput> {
  if (scopes.tenantWide) return {};
  const warehouses = await grantedRefs(db, 'warehouse', merchant_id, scopes.warehouses);
  const branches = await grantedRefs(db, 'branch', merchant_id, scopes.branches);
  return {
    AND: [
      { OR: [{ warehouse_id: { not: null } }, { branch_id: { not: null } }] },
      dimension('warehouse_id', warehouses),
      dimension('branch_id', branches),
    ],
  };
}
