import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { BatchFacts } from './suggestion-rules';

type BatchRow = Omit<BatchFacts, 'net_vnd'> & { net_vnd: bigint };

/** Integer VND read from BIGINT: a value outside 0..MAX_SAFE_INTEGER fails closed (500). */
export function safeVnd(value: bigint | number): number {
  const n = typeof value === 'bigint' ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 0 || BigInt(n) !== BigInt(value)) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Số tiền vượt giới hạn xử lý', false);
  }
  return n;
}

/**
 * D3/D6: every batch of the shop's STAGED carrier statements for an account in scope, one row per
 * (account, reference) from that account's latest revision, whose net transfer (COD minus fees)
 * equals one of the given amounts. Filtering by amount happens after the latest revision is
 * chosen, so an older revision never stands in for a changed batch. A2 (D13) reads it again,
 * under the shop lock, for the one account a decision names.
 */
export async function readBatches(
  tx: Prisma.TransactionClient,
  merchantId: string,
  accounts: string[],
  amounts: number[]
): Promise<BatchFacts[]> {
  if (!accounts.length || !amounts.length) return [];
  const rows = await tx.$queryRaw<BatchRow[]>`
    SELECT b.* FROM (
      SELECT DISTINCT ON (i.carrier_account_id, l.batch_ref)
        i.carrier_account_id::text AS carrier_account_id,
        a.carrier_code::text AS carrier_code,
        i.id::text AS carrier_statement_import_id,
        l.batch_ref AS batch_ref,
        (SUM(l.cod_vnd) - SUM(l.fee_total_vnd))::bigint AS net_vnd,
        to_char(MAX(l.reported_on), 'YYYY-MM-DD') AS batch_date
      FROM carrier_statement_imports i
      JOIN carrier_statement_import_lines l
        ON l.import_id = i.id AND l.merchant_id = i.merchant_id
      JOIN carrier_accounts a ON a.id = i.carrier_account_id AND a.merchant_id = i.merchant_id
      WHERE i.merchant_id = ${merchantId}::uuid
        AND i.status = 'STAGED'
        AND l.status <> 'ERROR'
        AND l.batch_ref IS NOT NULL
        AND i.carrier_account_id = ANY(${accounts}::uuid[])
      GROUP BY i.carrier_account_id, a.carrier_code, i.id, i.revision, l.batch_ref
      ORDER BY i.carrier_account_id, l.batch_ref, i.revision DESC
    ) b
    WHERE b.net_vnd = ANY(${amounts.map(String)}::bigint[]) AND b.batch_date IS NOT NULL`;
  return rows.map((r) => ({ ...r, net_vnd: safeVnd(r.net_vnd) }));
}
