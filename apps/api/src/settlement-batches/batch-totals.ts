import type { Prisma } from '@prisma/client';
import type { SettlementBatchPeriodTotals } from '@shipde/contracts';
import { toVnd } from './batch-input';

type Tx = Prisma.TransactionClient;

/** The one aggregate the totals come from: counts of non-null values and sums per column. */
export interface BatchAggregate {
  _count: {
    _all: number;
    carrier_reported_waybill_count: number;
    bank_received_amount_vnd: number;
  };
  _sum: {
    carrier_reported_amount_vnd: bigint | null;
    carrier_reported_waybill_count: number | bigint | null;
    bank_received_amount_vnd: bigint | null;
  };
}

/** A sum leaves as an exact JSON integer or fails closed (FEAT-BAT-02 D7, 500 INTERNAL_ERROR). */
const exact = (sum: number | bigint | null) => toVnd(BigInt(sum ?? 0));

/**
 * FEAT-BAT-01 D12: control totals over every batch of the period. A missing waybill count or bank
 * observation is counted separately, never added as 0 to a stated one.
 */
export function periodTotals(agg: BatchAggregate): SettlementBatchPeriodTotals {
  const batches = agg._count._all;
  return {
    batch_count: batches,
    carrier_reported_amount_vnd: exact(agg._sum.carrier_reported_amount_vnd),
    carrier_reported_waybill_count: exact(agg._sum.carrier_reported_waybill_count),
    batches_without_waybill_count: batches - agg._count.carrier_reported_waybill_count,
    bank_received_amount_vnd: exact(agg._sum.bank_received_amount_vnd),
    batches_without_bank_data: batches - agg._count.bank_received_amount_vnd,
  };
}

/** Reads the totals of one period of the shop on the caller's snapshot (no paging, no lock). */
export async function readPeriodTotals(tx: Tx, merchantId: string, periodId: string) {
  const agg = await tx.settlementBatch.aggregate({
    where: { merchant_id: merchantId, period_id: periodId },
    _count: { _all: true, carrier_reported_waybill_count: true, bank_received_amount_vnd: true },
    _sum: {
      carrier_reported_amount_vnd: true,
      carrier_reported_waybill_count: true,
      bank_received_amount_vnd: true,
    },
  });
  return periodTotals(agg);
}
