import { randomUUID } from 'node:crypto';
import { OutboxStatusEnum, type Prisma, type ShipmentCreateCommand } from '@prisma/client';
import {
  NOTIFICATION_EVENT,
  NotificationEventType,
  buildNotificationOutboxKey,
  validateNotificationEnvelope,
  type NotificationOutboxEnvelope,
} from '@shipde/contracts';
import { isUuid } from '../orders/order-input';
import { orderOrigin } from '../orders/order-scope';

type Tx = Prisma.TransactionClient;
const EVENT = NotificationEventType.EVT_COM_09_05;
/** EVT-COM-09-05 needs a branch and a warehouse in the payload; an order may have neither. */
export const UNASSIGNED = 'UNASSIGNED';

/**
 * The EVT-COM-09-05 envelope for one attempt whose outcome is unknown (FEAT-SHP-02 D14). The draft
 * carries ST-SHIPMENT, so it is the shipment id; the attempt is `<command id>:<attempt>`. The resolved
 * branch and warehouse scope the recipients (null reaches every eligible role).
 */
export function createUnknownEnvelope(
  command: Pick<ShipmentCreateCommand, 'id' | 'merchant_id' | 'draft_id' | 'attempt'> & {
    carrier_account_id: string;
  },
  origin: { branch_id: string | null; warehouse_id: string | null },
  at: Date
): NotificationOutboxEnvelope {
  return {
    schema_version: 1,
    event: EVENT,
    occurred_at: at.toISOString(),
    merchant_id: command.merchant_id,
    is_resolution: false,
    source: {
      type: 'shipment_create_command',
      id: command.id,
      branch_id: origin.branch_id,
      warehouse_id: origin.warehouse_id,
      carrier_account_id: command.carrier_account_id,
    },
    payload: {
      shipment_id: command.draft_id,
      create_attempt_id: `${command.id}:${command.attempt}`,
      branch_id: origin.branch_id ?? UNASSIGNED,
      warehouse_id: origin.warehouse_id ?? UNASSIGNED,
    },
  };
}

/**
 * Writes the create_unknown notice of the command's current attempt into the outbox, in the
 * transaction that recorded the unknown outcome. One notice per attempt: a row with the same key
 * means it was already written. Returns true when a row was written.
 */
export async function notifyCreateUnknown(
  tx: Tx,
  command: ShipmentCreateCommand,
  cid: string
): Promise<boolean> {
  const { merchant_id } = command;
  const draft = await tx.shipmentDraft.findFirstOrThrow({
    where: { id: command.draft_id, merchant_id },
    select: { order: { select: { branch_id: true, warehouse_id: true } } },
  });
  const origin = await orderOrigin(tx, merchant_id, draft.order);
  const envelope = createUnknownEnvelope(command, origin, new Date());
  const check = validateNotificationEnvelope(envelope);
  if (!check.valid || !check.sourceFingerprint) throw new Error('Invalid EVT-COM-09-05 envelope');
  const idempotency_key = buildNotificationOutboxKey({
    merchantId: merchant_id,
    eventType: EVENT,
    sourceFingerprint: check.sourceFingerprint,
  });
  if (await tx.outboxEvent.count({ where: { idempotency_key } })) return false;
  await tx.outboxEvent.create({
    data: {
      event_type: NOTIFICATION_EVENT,
      payload: envelope as unknown as Prisma.InputJsonValue,
      correlation_id: isUuid(cid) ? cid.toLowerCase() : randomUUID(),
      idempotency_key,
      status: OutboxStatusEnum.PENDING,
    },
  });
  return true;
}
