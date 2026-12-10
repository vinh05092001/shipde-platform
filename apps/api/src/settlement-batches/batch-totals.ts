import { Prisma } from '@prisma/client';
import type { SettlementBatchPeriodTotals } from '@shipde/contracts';
import { toVnd } from './batch-input';

type Tx = Prisma.TransactionClient;

/** Carrier counts and sums; official bank receipts are aggregated separately. */
export interface BatchAggregate {
  _count: {
    _all: number;
    carrier_reported_waybill_count: number;
  };
  _sum: {
    carrier_reported_amount_vnd: bigint | null;
    carrier_reported_waybill_count: number | bigint | null;
  };
}

/** A sum leaves as an exact JSON integer or fails closed (FEAT-BAT-02 D7, 500 INTERNAL_ERROR). */
const exact = (sum: number | bigint | null) => toVnd(BigInt(sum ?? 0));

/**
 * FEAT-BAT-01 D12: control totals over every batch of the period. A missing waybill count or bank
 * allocation is counted separately, never added as 0 to a stated one.
 */
export function periodTotals(
  agg: BatchAggregate,
  bank: { amount: bigint; batches: bigint }
): SettlementBatchPeriodTotals {
  const batches = agg._count._all;
  return {
    batch_count: batches,
    carrier_reported_amount_vnd: exact(agg._sum.carrier_reported_amount_vnd),
    carrier_reported_waybill_count: exact(agg._sum.carrier_reported_waybill_count),
    batches_without_waybill_count: batches - agg._count.carrier_reported_waybill_count,
    bank_received_amount_vnd: toVnd(bank.amount),
    batches_without_bank_data: batches - toVnd(bank.batches),
  };
}

/** Reads the totals of one period of the shop on the caller's snapshot (no paging, no lock). */
export async function readPeriodTotals(tx: Tx, merchantId: string, periodId: string) {
  const agg = await tx.settlementBatch.aggregate({
    where: { merchant_id: merchantId, period_id: periodId },
    _count: { _all: true, carrier_reported_waybill_count: true },
    _sum: {
      carrier_reported_amount_vnd: true,
      carrier_reported_waybill_count: true,
    },
  });
  const [bank] = await tx.$queryRaw<{ amount: string; batches: bigint }[]>`
    SELECT COALESCE(SUM(a.amount_vnd), 0)::text AS amount, COUNT(DISTINCT b.id) AS batches
    FROM settlement_batches b
    JOIN bank_allocations a ON ${allocationIdentity}
    WHERE b.merchant_id = ${merchantId}::uuid AND b.period_id = ${periodId}::uuid`;
  return periodTotals(agg, { amount: BigInt(bank.amount), batches: bank.batches });
}

// This tuple is unique across periods and stable across statement revisions. Reversal deletes
// the live link; no historical audit row or manual amount participates in either totals query.
const allocationIdentity = Prisma.sql`
  a.merchant_id = b.merchant_id AND a.carrier_account_id = b.carrier_account_id
  AND a.batch_ref = b.external_batch_ref`;

/** One query for the entire page (and one on a write response); absent key means no live links. */
export async function readBatchReceipts(
  tx: Tx,
  merchantId: string,
  periodId: string,
  batchIds: string[]
) {
  if (!batchIds.length) return new Map<string, bigint>();
  const ids = Prisma.join(batchIds.map((id) => Prisma.sql`${id}::uuid`));
  const rows = await tx.$queryRaw<{ id: string; amount: string }[]>`
    SELECT b.id, SUM(a.amount_vnd)::text AS amount
    FROM settlement_batches b
    JOIN bank_allocations a ON ${allocationIdentity}
    WHERE b.merchant_id = ${merchantId}::uuid AND b.period_id = ${periodId}::uuid
      AND b.id IN (${ids})
    GROUP BY b.id`;
  return new Map(rows.map(({ id, amount }) => [id, BigInt(amount)]));
}
