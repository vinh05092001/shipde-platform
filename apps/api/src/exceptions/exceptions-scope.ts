import type { Prisma } from '@prisma/client';
import type { OrderScopes, ScopeGrant } from '../orders/order-scope';

type RowReader = Pick<Prisma.TransactionClient, 'warehouse' | 'branch'>;
type Kind = 'warehouse' | 'branch';

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
/** D6: an operator sees a case due within this many hours as DUE_SOON. */
export const DUE_SOON_HOURS = 4;

/**
 * The stored references (row id or code) that resolve to a granted row under the FEAT-SRC-01 rule:
 * a lowercase UUID names the row with that id first, anything else its code. So a granted row's
 * code is kept only when it is not also the id of another, ungranted row of this shop.
 * `null` means every value is allowed; an empty array allows none (empty scope denies).
 */
export async function grantedRefs(
  db: RowReader,
  kind: Kind,
  merchant_id: string,
  grant: ScopeGrant
): Promise<string[] | null> {
  if (grant.all) return null;
  if (grant.ids.length === 0) return [];
  const find = (where: Prisma.WarehouseWhereInput & Prisma.BranchWhereInput) =>
    kind === 'warehouse'
      ? db.warehouse.findMany({ where, select: { id: true, code: true } })
      : db.branch.findMany({ where, select: { id: true, code: true } });
  const rows = await find({ merchant_id, id: { in: grant.ids } });
  const uuidCodes = rows.map((row) => row.code).filter((code) => UUID.test(code));
  const shadowed = uuidCodes.length
    ? new Set((await find({ merchant_id, id: { in: uuidCodes } })).map((row) => row.id))
    : new Set<string>();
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
 * D4, the order read rule applied to a case's own branch and warehouse: tenant-wide readers see
 * every case of the shop; anyone else needs every present dimension granted, and a case with
 * neither dimension is visible only tenant-wide.
 */
export async function caseScopeWhere(
  db: RowReader,
  merchant_id: string,
  scopes: OrderScopes
): Promise<Prisma.ExceptionCaseWhereInput> {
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

/** D6: OVERDUE once the deadline has passed, DUE_SOON within DUE_SOON_HOURS, else ON_TRACK. */
export function dueState(deadline: Date, now: Date) {
  const left = deadline.getTime() - now.getTime();
  if (left <= 0) return 'OVERDUE' as const;
  return left <= DUE_SOON_HOURS * 3600 * 1000 ? ('DUE_SOON' as const) : ('ON_TRACK' as const);
}

/** A stored COD that cannot leave as an exact, non-negative integer VND number. */
export class CodAmountRangeError extends RangeError {}

/**
 * Integer VND for JSON (BigInt is never sent). An amount below 0 or above the safe-integer range
 * cannot be shown exactly, so it fails the request instead of being rounded or sent negative.
 */
export function codVnd(amount: bigint): number {
  if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER))
    throw new CodAmountRangeError('COD amount outside the exact integer VND range');
  return Number(amount);
}
