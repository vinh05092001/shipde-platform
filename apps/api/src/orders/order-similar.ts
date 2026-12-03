import type { Prisma } from '@prisma/client';
import {
  orderInScope,
  orderOrigin,
  type OrderOrigin,
  type OrderScopes,
  type ScopeGrant,
} from './order-scope';

/** FEAT-SRC-03 AC-08: how far back a similar order counts. */
export const SIMILAR_WINDOW_MS = 24 * 60 * 60 * 1000;

type SimilarReader = Pick<Prisma.TransactionClient, 'order' | 'warehouse' | 'branch' | 'user'>;
type Column = 'branch_id' | 'warehouse_id';

/**
 * The stored forms of one Vietnamese number. The parser keeps the prefix as typed (0 or +84) after
 * removing spaces, dots and dashes, so the same recipient may be stored either way.
 */
export function phoneVariants(phone: string): string[] {
  if (phone.startsWith('+84')) return [phone, `0${phone.slice(3)}`];
  if (phone.startsWith('0')) return [phone, `+84${phone.slice(1)}`];
  return [phone];
}

/**
 * The stored values that can resolve to a granted row: its id or its code (orders store either).
 * A dimension the order leaves empty is allowed, as in the read rule. `null` means no restriction.
 */
async function grantFilter(
  tx: SimilarReader,
  merchant_id: string,
  column: Column,
  grant: ScopeGrant
): Promise<Prisma.OrderWhereInput | null> {
  if (grant.all) return null;
  const where = { merchant_id, id: { in: grant.ids } };
  const select = { id: true, code: true };
  const rows =
    grant.ids.length === 0
      ? []
      : column === 'warehouse_id'
        ? await tx.warehouse.findMany({ where, select })
        : await tx.branch.findMany({ where, select });
  const refs = [...new Set(rows.flatMap((row) => [row.id, row.code]))];
  return { OR: [{ [column]: null }, { [column]: { in: refs } }] };
}

/**
 * FEAT-SRC-03 D11/D12: true when an order of this shop with the same recipient phone and the same COD
 * was created in the last 24 hours and lies inside the actor's read scope (the FEAT-SRC-01 read rule,
 * so an order the actor could not open never matches). The scope narrows the query itself, so orders
 * outside it are never read and can neither add nor hide a match; there is no row limit. The remaining
 * distinct origins are then checked exactly with the read rule. Only existence is reported.
 */
export async function similarOrderExists(
  tx: SimilarReader,
  merchant_id: string,
  match: { phone: string; cod_vnd: number },
  scopes: OrderScopes,
  now = Date.now()
): Promise<boolean> {
  const base: Prisma.OrderWhereInput = {
    merchant_id,
    created_at: { gte: new Date(now - SIMILAR_WINDOW_MS) },
    cod_amount: BigInt(match.cod_vnd),
    recipient_phone: { in: phoneVariants(match.phone) },
  };
  if (scopes.tenantWide)
    return (await tx.order.findFirst({ where: base, select: { id: true } })) !== null;
  const filters = [
    await grantFilter(tx, merchant_id, 'warehouse_id', scopes.warehouses),
    await grantFilter(tx, merchant_id, 'branch_id', scopes.branches),
  ].filter((f): f is Prisma.OrderWhereInput => f !== null);
  // Without tenant-wide reads an order with neither a branch nor a warehouse is never visible.
  const where: Prisma.OrderWhereInput = {
    ...base,
    AND: [...filters, { OR: [{ branch_id: { not: null } }, { warehouse_id: { not: null } }] }],
  };
  const origins = await tx.order.findMany({
    where,
    select: { branch_id: true, warehouse_id: true },
    distinct: ['branch_id', 'warehouse_id'],
  });
  for (const row of origins) {
    const origin: OrderOrigin = await orderOrigin(tx, merchant_id, row);
    if (orderInScope(scopes, origin)) return true;
  }
  return false;
}
