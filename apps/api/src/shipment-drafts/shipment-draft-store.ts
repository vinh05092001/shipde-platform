import type { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { isUuid } from '../orders/order-input';
import type { ActorContext } from '../rbac/rbac.dto';
import { draftView } from './shipment-draft-access';

type Tx = Prisma.TransactionClient;

/**
 * Statuses that no longer hold the source order: a failed create and a discarded draft (D12). Every
 * other status keeps the order's one open draft, as the partial unique index does in SQL.
 */
export const RELEASED_STATUSES = ['CREATE_FAILED', 'DISCARDED'] as const;

/** One draft of this shop with its order's scope columns; a malformed id is simply not found. */
export function findDraft(tx: Tx, merchant_id: string, id: string) {
  if (!isUuid(id)) return null;
  return tx.shipmentDraft.findFirst({
    where: { id: id.toLowerCase(), merchant_id },
    include: { order: { select: { branch_id: true, warehouse_id: true } } },
  });
}

export async function currentVersion(
  tx: Tx,
  draft: { id: string; merchant_id: string; version: number }
) {
  const row = await tx.shipmentDraftVersion.findFirst({
    where: { draft_id: draft.id, merchant_id: draft.merchant_id, version: draft.version },
  });
  // The version row is written in the same transaction as the pointer; a gap is a data fault.
  if (!row) throw new Error('shipment draft version missing');
  return row;
}

/** The draft as the API returns it, read again inside the caller's transaction. */
export async function draftViewById(tx: Tx, merchant_id: string, id: string) {
  const draft = await findDraft(tx, merchant_id, id);
  if (!draft) throw new Error('shipment draft missing');
  return draftView(draft, await currentVersion(tx, draft));
}

/** Audit holds ids, version and field names only; the note text never leaves the draft. */
export function draftAudit(tx: Tx, actor: ActorContext, action: string, id: string, facts: object) {
  return tx.auditLog.create({
    data: {
      merchant_id: actor.merchantId,
      user_id: actor.userId,
      actor: actor.userId,
      action,
      entity_type: 'ShipmentDraft',
      entity_id: id,
      new_value: redactSensitiveData(facts) as Prisma.InputJsonObject,
    },
  });
}
