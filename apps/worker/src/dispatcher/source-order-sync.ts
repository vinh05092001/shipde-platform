import { OutboxStatusEnum } from '@prisma/client';
import { SOURCE_ORDER_SYNC_EVENT } from '@shipde/contracts';

/**
 * FEAT-SHP-06 A2 (D12): consumer of the SOURCE_ORDER_SHIPPING_STATUS outbox event. The producer
 * wrote the order's shipping status in the transaction that committed the event, so for a manual
 * order (Ship Dễ is its source of record) the sync is complete and the event is PUBLISHED. No
 * Pancake/OMS push adapter exists, so any other source is settled FAILED (a visible dead letter),
 * never reported published.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type SyncVerdict =
  | { kind: 'PUBLISHED' }
  | {
      kind: 'FAILED';
      error: 'MALFORMED_PAYLOAD' | 'SOURCE_ORDER_NOT_FOUND' | 'SOURCE_ADAPTER_UNAVAILABLE';
    };

/** The order ids an event names, or null when the payload is not a v1 source-sync payload. */
export function syncTarget(payload: unknown): { merchant_id: string; order_id: string } | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const p = payload as Record<string, unknown>;
  const own = (key: string) => (Object.hasOwn(p, key) ? p[key] : undefined);
  const merchant_id = own('merchant_id');
  const order_id = own('order_id');
  if (own('schema_version') !== 1 || own('shipping_status') !== 'CANCELLED') return null;
  if (typeof merchant_id !== 'string' || !UUID.test(merchant_id)) return null;
  if (typeof order_id !== 'string' || !UUID.test(order_id)) return null;
  return { merchant_id, order_id };
}

/** The verdict for one event, given the order it names as read now (merchant-scoped). */
export function syncVerdict(
  payload: unknown,
  order: { source_type: string } | null | undefined
): SyncVerdict {
  if (!syncTarget(payload)) return { kind: 'FAILED', error: 'MALFORMED_PAYLOAD' };
  if (!order) return { kind: 'FAILED', error: 'SOURCE_ORDER_NOT_FOUND' };
  if (order.source_type.toLowerCase() !== 'manual')
    return { kind: 'FAILED', error: 'SOURCE_ADAPTER_UNAVAILABLE' };
  return { kind: 'PUBLISHED' };
}

/** The subset of the Prisma client the consumer uses. */
export type SyncDb = {
  outboxEvent: {
    findMany(args: object): Promise<{ id: string; payload: unknown }[]>;
    updateMany(args: object): Promise<{ count: number }>;
  };
  order: { findFirst(args: object): Promise<{ source_type: string } | null> };
};

/**
 * Settles due PENDING source-sync events. Each settle is one conditional update on
 * `status = PENDING`, so an event is settled once (a concurrent or later tick matches nothing) and
 * never passes through PROCESSING.
 */
export async function dispatchSourceOrderSync(
  db: SyncDb,
  limit = 10,
  now = () => new Date()
): Promise<{ published: number; failed: number }> {
  const due = await db.outboxEvent.findMany({
    where: {
      event_type: SOURCE_ORDER_SYNC_EVENT,
      status: OutboxStatusEnum.PENDING,
      scheduled_at: { lte: now() },
    },
    orderBy: { scheduled_at: 'asc' },
    take: limit,
    select: { id: true, payload: true },
  });
  const settled = { published: 0, failed: 0 };
  for (const event of due) {
    const target = syncTarget(event.payload);
    const order = target
      ? await db.order.findFirst({
          where: { id: target.order_id, merchant_id: target.merchant_id },
          select: { source_type: true },
        })
      : null;
    const verdict = syncVerdict(event.payload, order);
    const data =
      verdict.kind === 'PUBLISHED'
        ? { status: OutboxStatusEnum.PUBLISHED, published_at: now(), last_error: null }
        : {
            status: OutboxStatusEnum.FAILED,
            last_error: verdict.error,
            attempts: { increment: 1 },
          };
    const moved = await db.outboxEvent.updateMany({
      where: { id: event.id, status: OutboxStatusEnum.PENDING },
      data,
    });
    if (moved.count === 1) settled[verdict.kind === 'PUBLISHED' ? 'published' : 'failed']++;
  }
  return settled;
}
