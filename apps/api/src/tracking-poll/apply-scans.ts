import type { CarrierCodeEnum, Prisma, ShipmentStatusEnum } from '@prisma/client';
import type { CheckedEvent } from './poll-policy';
import { queueUnmapped } from './unmapped-queue';
import { mapPolledScans, type MappedScans } from './version-mapping';

/** Channel a scan arrived through; stored in `shipment_events.source`. */
export type ScanSource = 'POLLING' | 'WEBHOOK';

export type AppliedScans = {
  /** Scans newly appended; repeats already stored by either channel are not counted. */
  stored: number;
  /** Scans no mapping version maps (stored nowhere but the unmapped queue). */
  unmappedScans: number;
  mapped: MappedScans;
  /** The shipment status after this call, when it moved. */
  advancedTo: ShipmentStatusEnum | null;
};

/**
 * The one event-application path shared by tracking polling (FEAT-TRK-02) and carrier webhook
 * processing (FEAT-TRK-01), inside the caller's transaction:
 *
 * 1. Lock the shipment row (`FOR NO KEY UPDATE`, which does not block event inserts' foreign key
 *    checks), so two channels applying scans to one shipment run one after the other.
 * 2. Map each scan by the FEAT-TRK-03 version in force at its own `occurred_at` (A3 D18).
 * 3. Append the mapped scans idempotently: the (shipment, raw status, occurrence) key drops a scan
 *    either channel already stored (BR-TRK-02).
 * 4. Queue unmapped raw statuses for the mapping owners (A3 D20).
 * 5. Move `shipments.current_status` to the status of the event that occurred last (FEAT-TRK-04
 *    D2), only when it differs. An older scan arriving late never moves a shipment backwards.
 */
export async function applyCarrierScans(
  tx: Prisma.TransactionClient,
  target: { id: string; merchant_id: string; carrier_code: CarrierCodeEnum },
  scans: readonly CheckedEvent[],
  source: ScanSource
): Promise<AppliedScans> {
  await tx.$queryRaw`
    SELECT 1 FROM shipments
    WHERE id = ${target.id}::uuid AND merchant_id = ${target.merchant_id}::uuid
    FOR NO KEY UPDATE`;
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
  const advancedTo = stored > 0 ? await advanceShipmentStatus(tx, target) : null;
  return { stored, unmappedScans: mapped.unmappedScans, mapped, advancedTo };
}

/**
 * D2 ordering: the event that occurred last (ties: later receipt, then id, as `EVENT_ORDER`)
 * decides. The update runs only when that status differs from the recorded one, bumps the row
 * version (BR-27 optimistic lock) and records the first delivery time.
 */
export async function advanceShipmentStatus(
  tx: Prisma.TransactionClient,
  target: { id: string; merchant_id: string }
): Promise<ShipmentStatusEnum | null> {
  const rows = await tx.$queryRaw<{ current_status: ShipmentStatusEnum }[]>`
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
      AND s.current_status <> l.normalized_status
    RETURNING s.current_status`;
  return Array.isArray(rows) && rows[0]?.current_status ? rows[0].current_status : null;
}
