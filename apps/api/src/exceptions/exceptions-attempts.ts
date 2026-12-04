import { Prisma } from '@prisma/client';

type Reader = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** The canonical status of FEAT-TRK-03 that marks a failed delivery attempt (D13). */
export const FAILED_ATTEMPT_STATUS = 'DELIVERY_FAILED';

/**
 * D13: per shipment of this shop, the stored carrier events whose raw status the carrier's mapping
 * version in force at the event's `occurred_at` (latest start at or before it, FEAT-TRK-03 D3)
 * maps exactly (D4) to DELIVERY_FAILED. An unmapped raw status, or an event before the carrier's
 * first version, joins no mapping row and never counts.
 */
function failedSql(merchant_id: string, only: Prisma.Sql, having: Prisma.Sql) {
  return Prisma.sql`
    SELECT e.shipment_id::text AS shipment_id, count(*)::int AS failed
    FROM shipment_events e
    JOIN shipments s ON s.id = e.shipment_id AND s.merchant_id = ${merchant_id}::uuid
    JOIN LATERAL (
      SELECT v.id FROM tracking_status_mapping_versions v
      WHERE v.carrier_code = s.carrier_code AND v.effective_from <= e.occurred_at
      ORDER BY v.effective_from DESC
      LIMIT 1
    ) version ON true
    JOIN tracking_status_mappings m
      ON m.version_id = version.id AND m.raw_status = e.raw_status
    WHERE m.canonical_status = ${FAILED_ATTEMPT_STATUS} ${only}
    GROUP BY e.shipment_id ${having}`;
}

/** Failed delivery attempts of the given shipments; a shipment with none is absent (0). */
export async function failedAttemptCounts(
  db: Reader,
  merchant_id: string,
  shipmentIds: string[]
): Promise<Map<string, number>> {
  if (shipmentIds.length === 0) return new Map();
  const rows = await db.$queryRaw<{ shipment_id: string; failed: number }[]>(
    failedSql(
      merchant_id,
      Prisma.sql`AND e.shipment_id = ANY(${shipmentIds}::uuid[])`,
      Prisma.empty
    )
  );
  return new Map(rows.map((row) => [row.shipment_id, Number(row.failed)]));
}

/** Shipments of this shop's cases with at least `atLeast` (>= 1) failed delivery attempts. */
export async function shipmentsWithAttempts(
  db: Reader,
  merchant_id: string,
  atLeast: number
): Promise<string[]> {
  const rows = await db.$queryRaw<{ shipment_id: string }[]>(
    failedSql(
      merchant_id,
      Prisma.sql`AND EXISTS (SELECT 1 FROM exception_cases c
        WHERE c.shipment_id = e.shipment_id AND c.merchant_id = ${merchant_id}::uuid)`,
      Prisma.sql`HAVING count(*) >= ${atLeast}`
    )
  );
  return rows.map((row) => row.shipment_id);
}

/**
 * D12, D13: the attempt range as a case filter, applied before paging. `min` keeps shipments with
 * at least `min` failed attempts; `max` drops those with more than `max`. 0 needs no lookup.
 */
export async function attemptsWhere(
  min: number | undefined,
  max: number | undefined,
  atLeast: (n: number) => Promise<string[]>
): Promise<Prisma.ExceptionCaseWhereInput[]> {
  const where: Prisma.ExceptionCaseWhereInput[] = [];
  if (min !== undefined && min > 0) where.push({ shipment_id: { in: await atLeast(min) } });
  if (max !== undefined) where.push({ shipment_id: { notIn: await atLeast(max + 1) } });
  return where;
}
