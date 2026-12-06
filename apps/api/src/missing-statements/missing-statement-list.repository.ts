// FEAT-MIS-01 A2: one page of a shop's delivered waybills without a statement line (D9-D11). The
// caller supplies the session shop, the carrier accounts inside the actor's grants and the resolved
// branch/warehouse scope, and runs this in its own snapshot.
import { Prisma } from '@prisma/client';
import type { ShipmentScopeRefs } from '../cod-ledger/cod-scope';

/** The shipment columns the classification and the response need; no money, no recipient data. */
export interface MissingShipmentRow {
  readonly id: string;
  readonly tracking_code: string;
  readonly carrier_account_id: string;
  readonly delivered_at: Date | null;
}

export interface MissingPageQuery {
  readonly merchantId: string;
  /** Non-empty; already bound to the session shop and the actor's carrier-account grants. */
  readonly accountIds: readonly string[];
  readonly scope: ShipmentScopeRefs;
  readonly page: number;
  readonly pageSize: number;
}

type RawReader = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** `shipmentScope` (FEAT-COD-01 D7) as SQL: every present dimension granted, never neither. */
function scopeSql(scope: ShipmentScopeRefs): Prisma.Sql {
  if (scope.tenantWide) return Prisma.empty;
  const dimension = (column: 'branch_id' | 'warehouse_id', refs: string[] | null) =>
    refs === null
      ? Prisma.empty
      : Prisma.sql`AND (s.${Prisma.raw(column)} IS NULL OR s.${Prisma.raw(column)} = ANY(${refs}::text[]))`;
  return Prisma.sql`AND NOT (s.branch_id IS NULL AND s.warehouse_id IS NULL)
    ${dimension('branch_id', scope.branches)}
    ${dimension('warehouse_id', scope.warehouses)}`;
}

/**
 * D10: a waybill leaves the list once a stored match result for it is MATCHED or a manual link to
 * it is LINKED in the same shop. Reads page_size + 1 rows so the caller can tell whether more exist.
 */
export function missingPageSql(q: MissingPageQuery): Prisma.Sql {
  return Prisma.sql`
    SELECT s.id::text AS id, s.tracking_code, s.carrier_account_id::text AS carrier_account_id,
           missing_statement_delivery_time(s.id, s.delivered_at) AS delivered_at
    FROM shipments s
    WHERE s.merchant_id = ${q.merchantId}::uuid
      AND missing_statement_is_delivered(s.id, s.current_status)
      AND s.carrier_account_id = ANY(${[...q.accountIds]}::uuid[])
      ${scopeSql(q.scope)}
      AND NOT EXISTS (
        SELECT 1 FROM waybill_match_results r
        WHERE r.merchant_id = s.merchant_id AND r.shipment_id = s.id AND r.status = 'MATCHED')
      AND NOT EXISTS (
        SELECT 1 FROM carrier_statement_line_matches l
        WHERE l.merchant_id = s.merchant_id AND l.shipment_id = s.id AND l.status = 'LINKED')
    ORDER BY delivered_at ASC NULLS FIRST, s.id ASC
    LIMIT ${q.pageSize + 1} OFFSET ${(q.page - 1) * q.pageSize}`;
}

/** Throws a TypeError before any read when there is no account to read (the caller short-cuts). */
export async function readMissingPage(
  db: RawReader,
  q: MissingPageQuery
): Promise<MissingShipmentRow[]> {
  if (q.accountIds.length === 0) throw new TypeError('accountIds must not be empty');
  return db.$queryRaw<MissingShipmentRow[]>(missingPageSql(q));
}
