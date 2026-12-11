import { Prisma } from '@prisma/client';
import type { StatementCod } from './cod-ledger-view';

type Tx = Prisma.TransactionClient;

/**
 * The promoted line is the current carrier evidence. Joining the frozen match on its full
 * lineage excludes staged-only files and superseded batches without guessing by waybill.
 */
export function promotedExactCodSource(merchantId: string, shipmentIds: string[]) {
  return Prisma.sql`
    FROM waybill_match_results m
    JOIN carrier_statement_import_lines r
      ON r.merchant_id = m.merchant_id AND r.import_id = m.import_id
      AND r.row_number = m.row_number
    JOIN settlement_lines l
      ON l.merchant_id = m.merchant_id AND l.import_id = m.import_id
      AND l.row_number = m.row_number
    JOIN settlement_batches b
      ON b.merchant_id = l.merchant_id AND b.id = l.settlement_batch_id
      AND b.source_import_id = l.import_id
    JOIN carrier_statement_imports i
      ON i.merchant_id = l.merchant_id AND i.id = l.import_id
      AND i.carrier_account_id = b.carrier_account_id
    JOIN audit_periods p
      ON p.merchant_id = b.merchant_id AND p.id = b.period_id
      AND p.carrier_account_id = b.carrier_account_id
    JOIN shipments s
      ON s.merchant_id = m.merchant_id AND s.id = m.shipment_id
      AND s.carrier_account_id = i.carrier_account_id
    WHERE m.merchant_id = ${merchantId}::uuid
      AND m.shipment_id = ANY(${shipmentIds}::uuid[])
      AND m.status = 'MATCHED' AND m.rule = 'PRIMARY_EXACT'
      AND i.status = 'STAGED' AND r.status <> 'ERROR'`;
}

export async function promotedCodReports(
  tx: Tx,
  merchantId: string,
  shipmentIds: string[]
): Promise<(StatementCod & { row_count: number })[]> {
  const rows = await tx.$queryRaw<
    { shipment_id: string; statement_id: string; row_count: number; cod: string }[]
  >`
    SELECT m.shipment_id, i.id AS statement_id, COUNT(*)::int AS row_count,
           SUM(l.cod_vnd)::text AS cod
    ${promotedExactCodSource(merchantId, shipmentIds)}
    GROUP BY m.shipment_id, i.id`;
  return rows.map(({ cod, ...row }) => ({ ...row, cod_vnd: BigInt(cod) }));
}
