import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { SOURCE_ORDER_SYNC_EVENT } from '@shipde/contracts';
import { isUuid } from '../orders/order-input';

type Tx = Prisma.TransactionClient;

export type SourceSync = {
  merchant_id: string;
  order_id: string;
  shipment_id: string;
  cancel_request_id: string;
};

/** D16: one key per cancelled shipment; the unique column makes a repeat a no-op. */
export const sourceSyncKey = (merchant_id: string, shipment_id: string) =>
  `shp06:source-sync:${merchant_id}:${shipment_id}`;

/**
 * D15: syncs a carrier-confirmed cancel back to the source order, in the transaction that moved
 * the shipment to CANCELLED (the caller holds the shipment row lock). The order row is locked FOR NO
 * KEY UPDATE (merchant-scoped; a new shipment's FK check only takes FOR KEY SHARE, so inserts are
 * not blocked), then its shipments that are not CANCELLED are counted. Under READ COMMITTED the
 * count runs after the lock is granted, so of two cancels of one order's shipments the second sees
 * the first one's committed CANCELLED and exactly one syncs. An order with a live shipment left is
 * not cancelled: nothing is written. Otherwise the order shows CANCELLED and one outbox row
 * (D16, ids only) commits with it. Returns whether the order was synced.
 */
export async function syncSourceOrder(
  tx: Tx,
  sync: SourceSync,
  now: Date,
  cid: string
): Promise<boolean> {
  const { merchant_id, order_id, shipment_id } = sync;
  const rows = await tx.$queryRaw<{ id: string; source_type: string }[]>`
    SELECT id::text AS id, source_type FROM orders
    WHERE id = ${order_id}::uuid AND merchant_id = ${merchant_id}::uuid FOR NO KEY UPDATE`;
  const order = rows[0];
  // The shipment's FK (merchant-scoped) guarantees the row; its absence is a broken invariant.
  if (!order) throw new Error('source order of the cancelled shipment is missing');
  const live = await tx.shipment.count({
    where: { merchant_id, order_id, NOT: { current_status: 'CANCELLED' } },
  });
  if (live > 0) return false;
  await tx.order.updateMany({
    where: { id: order_id, merchant_id },
    data: { shipping_status: 'CANCELLED', shipping_status_at: now },
  });
  const idempotency_key = sourceSyncKey(merchant_id, shipment_id);
  await tx.outboxEvent.upsert({
    where: { idempotency_key },
    update: {},
    create: {
      event_type: SOURCE_ORDER_SYNC_EVENT,
      payload: {
        schema_version: 1,
        merchant_id,
        order_id,
        source_system: order.source_type.toUpperCase(),
        shipment_id,
        cancel_request_id: sync.cancel_request_id,
        shipping_status: 'CANCELLED',
        occurred_at: now.toISOString(),
      },
      // D8: the request's correlation id only when it is a UUID (client text could carry PII).
      correlation_id: isUuid(cid) ? cid.toLowerCase() : randomUUID(),
      idempotency_key,
      status: 'PENDING',
    },
  });
  return true;
}
