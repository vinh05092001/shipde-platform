import type { Prisma } from '@prisma/client';
import { isUuid } from '../orders/order-input';

type ScopeReader = Pick<Prisma.TransactionClient, 'warehouse' | 'branch'>;

/**
 * The references an attachment's warehouse or branch may carry for one grant list: the grants as
 * written and the ids of the shop rows they name by id or code (COM-06 accepts either form).
 */
async function grantedRefs(
  tx: ScopeReader,
  kind: 'warehouse' | 'branch',
  merchantId: string,
  grants: string[]
): Promise<string[]> {
  if (!grants.length) return [];
  const where = {
    merchant_id: merchantId,
    OR: [{ id: { in: grants.filter(isUuid) } }, { code: { in: grants } }],
  };
  const select = { id: true };
  const rows =
    kind === 'warehouse'
      ? await tx.warehouse.findMany({ where, select })
      : await tx.branch.findMany({ where, select });
  return [...new Set([...grants, ...rows.map((row) => row.id)])];
}

async function dimension(
  tx: ScopeReader,
  kind: 'warehouse' | 'branch',
  merchantId: string,
  grants: string[]
): Promise<Prisma.AttachmentWhereInput | null> {
  if (grants.includes('*')) return null;
  const field = kind === 'warehouse' ? 'warehouse_id' : 'branch_id';
  const refs = await grantedRefs(tx, kind, merchantId, grants);
  return { OR: [{ [field]: null }, { [field]: { in: refs } }] };
}

/**
 * BR-COM06-05 per attachment: a non-wildcard user sees an attachment only when its own warehouse
 * and branch, where recorded, are inside their grants. The case snapshots, returns and counts only
 * the evidence that passes, so restricted evidence neither leaks its id nor meets EVIDENCE_REQUIRED.
 */
export async function evidenceScopeWhere(
  tx: ScopeReader,
  merchantId: string,
  warehouseScopes: string[],
  storeScopes: string[]
): Promise<Prisma.AttachmentWhereInput[]> {
  // One query at a time: both run on the same interactive transaction.
  const parts = [
    await dimension(tx, 'warehouse', merchantId, warehouseScopes),
    await dimension(tx, 'branch', merchantId, storeScopes),
  ];
  return parts.filter((part): part is Prisma.AttachmentWhereInput => part !== null);
}
