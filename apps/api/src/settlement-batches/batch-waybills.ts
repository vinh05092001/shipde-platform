import type { SettlementBatchWaybill, SettlementBatchWaybillTotals } from '@shipde/contracts';
import { BatchAmountRangeError, toVnd } from './batch-input';

/** One stored settlement line (FEAT-IMP-04 A3) as the waybill read selects it. */
export interface LineRow {
  id: string;
  row_number: number;
  waybill: string;
  cod_vnd: bigint;
  fee_total_vnd: bigint;
}

/** The whole-batch aggregate over every line (D17): no skip or take. */
export interface LineAggregate {
  count: number;
  cod: bigint | null;
  fee: bigint | null;
}

const MAX = BigInt(Number.MAX_SAFE_INTEGER);

/** D17: a signed amount (net, difference) to an exact JSON integer in ±(2^53−1), else 500. */
export function toSignedVnd(amount: bigint): number {
  if (amount < -MAX || amount > MAX) throw new BatchAmountRangeError();
  return Number(amount);
}

/** D16: a line's net is COD minus its fee total, the rule FEAT-IMP-04 sets the batch amount by. */
export function toWaybill(row: LineRow): SettlementBatchWaybill {
  return {
    id: row.id,
    row_number: row.row_number,
    waybill: row.waybill,
    cod_vnd: toVnd(row.cod_vnd),
    fee_total_vnd: toVnd(row.fee_total_vnd),
    net_vnd: toSignedVnd(row.cod_vnd - row.fee_total_vnd),
  };
}

/** The batch's control figures: its amount and the A2 stated waybill count (null = not stated). */
export interface BatchControl {
  reported: bigint;
  statedCount: number | null;
}

/**
 * D16: the control check, derived at read time. No line is NO_LINES; the line net sum equal to the
 * batch control amount is MATCHED; anything else is MISMATCH with the signed difference. D20: the
 * stated waybill count is compared with the line count separately; no count is NOT_STATED.
 */
export function lineTotals(agg: LineAggregate, batch: BatchControl): SettlementBatchWaybillTotals {
  const { reported, statedCount } = batch;
  const cod = agg.cod ?? 0n;
  const fee = agg.fee ?? 0n;
  const difference = cod - fee - reported;
  const control_status = agg.count === 0 ? 'NO_LINES' : difference === 0n ? 'MATCHED' : 'MISMATCH';
  return {
    line_count: agg.count,
    cod_vnd: toVnd(cod),
    fee_total_vnd: toVnd(fee),
    net_vnd: toSignedVnd(cod - fee),
    carrier_reported_amount_vnd: toVnd(reported),
    difference_vnd: toSignedVnd(difference),
    control_status,
    carrier_reported_waybill_count: statedCount,
    waybill_count_status:
      statedCount === null ? 'NOT_STATED' : statedCount === agg.count ? 'MATCHED' : 'MISMATCH',
  };
}
