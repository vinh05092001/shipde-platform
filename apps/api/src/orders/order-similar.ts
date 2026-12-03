import type { Prisma } from '@prisma/client';
import { orderInScope, orderOrigin, type OrderOrigin, type OrderScopes } from './order-scope';

/** FEAT-SRC-03 AC-08: how far back a similar order counts. */
export const SIMILAR_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Most recent candidates examined; each distinct origin costs one scope resolution. */
export const SIMILAR_CANDIDATES = 50;

type SimilarReader = Pick<Prisma.TransactionClient, 'order' | 'warehouse' | 'branch' | 'user'>;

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
 * FEAT-SRC-03 D11: true when an order of this shop with the same recipient phone and the same COD
 * was created in the last 24 hours and lies inside the actor's read scope (the FEAT-SRC-01 read rule,
 * so an order the actor could not open never matches). Only the existence is reported, never which
 * order or any of its values.
 */
export async function similarOrderExists(
  tx: SimilarReader,
  merchant_id: string,
  match: { phone: string; cod_vnd: number },
  scopes: OrderScopes,
  now = Date.now()
): Promise<boolean> {
  const candidates = await tx.order.findMany({
    where: {
      merchant_id,
      created_at: { gte: new Date(now - SIMILAR_WINDOW_MS) },
      cod_amount: BigInt(match.cod_vnd),
      recipient_phone: { in: phoneVariants(match.phone) },
    },
    select: { branch_id: true, warehouse_id: true },
    orderBy: { created_at: 'desc' },
    take: SIMILAR_CANDIDATES,
  });
  const seen = new Set<string>();
  for (const row of candidates) {
    const key = JSON.stringify([row.branch_id, row.warehouse_id]);
    if (seen.has(key)) continue;
    seen.add(key);
    const origin: OrderOrigin = await orderOrigin(tx, merchant_id, row);
    if (orderInScope(scopes, origin)) return true;
  }
  return false;
}
