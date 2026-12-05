import type { Prisma, ShipmentUpdateCommand } from '@prisma/client';
import { auditCorrelationId } from '../audit/audit-correlation';
import { inScopeSnapshot } from '../orders/order-scope';
import type { PrismaService } from '../prisma/prisma.service';
import type { FailureCode } from '../shipment-create/carrier-create-gateway';
import type { UpdateStatus } from './shipment-update-policy';

/** A stored outcome; UPDATE_NOT_APPLIED comes only from the reconciler (A2 D11). */
export type UpdateResult = {
  status: UpdateStatus;
  fee_vnd: bigint | null;
  failure_code: FailureCode | 'UPDATE_NOT_APPLIED' | null;
};
/** Who records an outcome: the correlation id for audit and the acting user (null: the reconciler). */
export type SettleCtx = { cid: string; user_id: string | null };
/**
 * `from`: the open statuses the caller may move; `manual`: the unknown outcome waits for a person
 * afterwards (A2 D11); `reconciled`: the background reconciler records it (D12).
 */
export type SettleMode = { from?: UpdateStatus[]; manual?: boolean; reconciled?: boolean };

export const UNKNOWN_RESULT: UpdateResult = {
  status: 'UPDATE_OUTCOME_UNKNOWN',
  fee_vnd: null,
  failure_code: null,
};

/**
 * Records an update outcome with a conditional update on the open status no person is waiting on,
 * so a late or concurrent writer changes nothing (D7, D12). Only UPDATED makes the new content
 * current, and only while the base version is still current; the audit row names the actor.
 */
export function settleUpdate(
  db: PrismaService,
  command: ShipmentUpdateCommand,
  result: UpdateResult,
  ctx: SettleCtx,
  { from = ['UPDATING'], manual = false, reconciled = false }: SettleMode = {}
) {
  return inScopeSnapshot(db, async (tx) => {
    const { id, merchant_id } = command;
    const now = new Date();
    const moved = await tx.shipmentUpdateCommand.updateMany({
      where: { id, merchant_id, status: { in: from }, manual_reconciliation: false },
      data: { ...result, manual_reconciliation: manual, updated_at: now },
    });
    if (moved.count === 1) {
      if (result.status === 'UPDATED')
        await tx.shipmentDraft.updateMany({
          where: { id: command.draft_id, merchant_id, version: command.base_version },
          data: {
            version: command.new_version,
            ...(ctx.user_id && { updated_by: ctx.user_id }),
            updated_at: now,
          },
        });
      await auditUpdate(tx, ctx.user_id, 'SHIPMENT_UPDATE_OUTCOME', command, ctx.cid, {
        status: result.status,
        failure_code: result.failure_code,
        fee_recorded: result.fee_vnd !== null,
        manual_reconciliation: manual,
        ...(reconciled && { reconciled: true }),
      });
    }
    return tx.shipmentUpdateCommand.findFirstOrThrow({ where: { id, merchant_id } });
  });
}

/** Ids, versions, field names and codes only: never the new values, the note or the fee. */
export function auditUpdate(
  tx: Prisma.TransactionClient,
  user_id: string | null,
  action: string,
  command: ShipmentUpdateCommand,
  cid: string,
  facts: object
) {
  return tx.auditLog.create({
    data: {
      merchant_id: command.merchant_id,
      user_id,
      actor: user_id ?? 'system',
      action,
      entity_type: 'ShipmentUpdateCommand',
      entity_id: command.id,
      new_value: {
        draft_id: command.draft_id,
        correlation_id: auditCorrelationId(cid),
        ...facts,
      } as Prisma.InputJsonObject,
    },
  });
}
