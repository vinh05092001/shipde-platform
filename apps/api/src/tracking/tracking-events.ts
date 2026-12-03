import { Prisma } from '@prisma/client';
import type { EventPage } from './tracking-lookup';
import { unknownCursor } from './tracking-lookup';
import type { TrackingEventRow } from './tracking-view';

/**
 * D9: one page of a shipment's events in the timeline order (occurred_at, received_at, id, all
 * descending), strictly after the cursor event. The cursor row is compared in SQL as a row value,
 * so the microsecond timestamps never round-trip through a millisecond JavaScript Date. Every event
 * is reached through the shop's own shipment (the event table has no tenant column). Returns the
 * page and the cursor for the next one, or null when this page reaches the oldest event.
 */
export async function eventsPage(
  tx: Prisma.TransactionClient,
  merchantId: string,
  shipmentId: string,
  page: EventPage
) {
  if (page.before) {
    const cursor = await tx.shipmentEvent.findFirst({
      where: { id: page.before, shipment_id: shipmentId, shipment: { merchant_id: merchantId } },
      select: { id: true },
    });
    if (!cursor) unknownCursor();
  }
  const after = page.before
    ? Prisma.sql`AND (e.occurred_at, e.received_at, e.id) < (
        SELECT c.occurred_at, c.received_at, c.id FROM shipment_events c
        WHERE c.id = ${page.before}::uuid AND c.shipment_id = ${shipmentId}::uuid)`
    : Prisma.empty;
  // One extra row tells whether an older page exists.
  const rows = await tx.$queryRaw<TrackingEventRow[]>`
    SELECT e.id, e.raw_status, e.normalized_status::text AS normalized_status,
           e.occurred_at, e.received_at, e.source
    FROM shipment_events e JOIN shipments s ON s.id = e.shipment_id
    WHERE e.shipment_id = ${shipmentId}::uuid AND s.merchant_id = ${merchantId}::uuid ${after}
    ORDER BY e.occurred_at DESC, e.received_at DESC, e.id DESC
    LIMIT ${page.limit + 1}`;
  const events = rows.slice(0, page.limit);
  const more = rows.length > page.limit;
  return { events, next_cursor: more ? events[events.length - 1].id : null };
}
