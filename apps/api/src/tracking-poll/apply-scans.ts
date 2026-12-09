import type { CarrierCodeEnum, Prisma } from '@prisma/client';
import type { CheckedEvent } from './poll-policy';
import { queueUnmapped } from './unmapped-queue';
import { mapPolledScans } from './version-mapping';

/** Both intake paths map, append and queue scans inside their caller's transaction. */
export async function applyCarrierScans(
  tx: Prisma.TransactionClient,
  target: { id: string; merchant_id: string; carrier_code: CarrierCodeEnum },
  scans: readonly CheckedEvent[],
  source: 'POLLING' | 'WEBHOOK'
) {
  const mapped = await mapPolledScans(tx, target.carrier_code, scans);
  let stored = 0;
  if (mapped.events.length > 0) {
    const created = await tx.shipmentEvent.createMany({
      data: mapped.events.map((event) => ({ ...event, shipment_id: target.id, source })),
      skipDuplicates: true,
    });
    stored = created.count;
  }
  await queueUnmapped(tx, target.carrier_code, mapped.unmapped);
  return { stored, unmappedScans: mapped.unmappedScans, mapped };
}

/**
 * D2 ordering: the event that occurred last (ties: later receipt, then id, as `EVENT_ORDER`)
 * decides. The update runs only when that status differs from the recorded one, bumps the row
 * version (BR-27 optimistic lock) and records the first delivery time.
 */
export async function advanceShipmentStatus(
  tx: Prisma.TransactionClient,
  target: { id: string; merchant_id: string }
): Promise<void> {
  await tx.$executeRaw`
    UPDATE shipments AS s
    SET current_status = l.normalized_status, version = s.version + 1,
      last_modified_by = 'system:carrier-tracking',
      delivered_at = CASE WHEN l.normalized_status = 'DELIVERED'
        THEN COALESCE(s.delivered_at, l.occurred_at) ELSE s.delivered_at END
    FROM (
      SELECT e.normalized_status, e.occurred_at FROM shipment_events e
      WHERE e.shipment_id = ${target.id}::uuid
      ORDER BY e.occurred_at DESC, e.received_at DESC, e.id DESC
      LIMIT 1
    ) AS l
    WHERE s.id = ${target.id}::uuid AND s.merchant_id = ${target.merchant_id}::uuid
      AND s.current_status <> l.normalized_status`;
}
