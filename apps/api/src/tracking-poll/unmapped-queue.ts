import { type CarrierCodeEnum, Prisma } from '@prisma/client';
import type { UnmappedReason } from './version-mapping';

/**
 * D20/D21: records the raw statuses one successful answer held unmapped, in the transaction that
 * stores its events, after the lease check. One statement per answer; rows in raw-status order so
 * concurrent accounts lock queue rows in the same order. `seen_count` stops at the integer maximum
 * instead of failing, and `last_seen_at` never moves back before `first_seen_at` when an older
 * transaction commits later. Carrier vocabulary only: no shop, shipment or scan data.
 */
export async function queueUnmapped(
  tx: Prisma.TransactionClient,
  carrier: CarrierCodeEnum,
  unmapped: ReadonlyMap<string, UnmappedReason>
): Promise<void> {
  if (unmapped.size === 0) return;
  const rows = [...unmapped].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const values = rows.map(
    ([raw, reason]) => Prisma.sql`(${carrier}::"CarrierCodeEnum", ${raw}, ${reason})`
  );
  await tx.$executeRaw`
    INSERT INTO tracking_unmapped_statuses (carrier_code, raw_status, last_reason)
    VALUES ${Prisma.join(values)}
    ON CONFLICT (carrier_code, raw_status) DO UPDATE SET
      last_seen_at = GREATEST(tracking_unmapped_statuses.last_seen_at, now()),
      seen_count = CASE WHEN tracking_unmapped_statuses.seen_count < 2147483647
        THEN tracking_unmapped_statuses.seen_count + 1
        ELSE tracking_unmapped_statuses.seen_count END,
      last_reason = EXCLUDED.last_reason`;
}
