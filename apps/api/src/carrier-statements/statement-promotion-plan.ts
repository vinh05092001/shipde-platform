import type { CarrierStatementPromotedBatch } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { corrupt } from './statement-read-views';

const MAX_VND = BigInt(Number.MAX_SAFE_INTEGER);

/** A staged line as the promotion reads it. */
export type PromotableLine = {
  row_number: number;
  status: string;
  waybill: string | null;
  batch_ref: string | null;
  cod_vnd: bigint | null;
  fee_total_vnd: bigint | null;
};

export type BatchGroup = {
  batch_ref: string;
  net_vnd: bigint;
  lines: { row_number: number; waybill: string; cod_vnd: bigint; fee_total_vnd: bigint }[];
};

/** A settlement batch already held for one of the references, with the revision it came from. */
export type HeldBatch = {
  id: string;
  external_batch_ref: string;
  period_id: string;
  source_import_id: string | null;
  source_revision: number | null;
  bank_received_amount_vnd: bigint | null;
};

export type BatchPlan = BatchGroup & { held: HeldBatch | null };

export const conflict = (code: string, message: string): never => {
  throw new CanonicalApiException(409, code, message, false);
};

/**
 * D24: one group per batch reference, in first-row order, with net = COD sum - fee sum. A STAGED
 * import has no ERROR line and complete keys and amounts on every line (A1 CHECK); anything else is
 * corrupt (non-retryable 500). A negative net is refused: negative adjustments are out of scope.
 */
export function groupLines(lines: PromotableLine[]): BatchGroup[] {
  if (!lines.length) corrupt();
  const groups = new Map<string, BatchGroup>();
  for (const l of lines) {
    const { waybill, batch_ref, cod_vnd, fee_total_vnd } = l;
    if (l.status === 'ERROR' || !waybill || !batch_ref || cod_vnd === null) corrupt();
    if (fee_total_vnd === null || cod_vnd < 0n || fee_total_vnd < 0n) corrupt();
    const group = groups.get(batch_ref!) ?? { batch_ref: batch_ref!, net_vnd: 0n, lines: [] };
    group.net_vnd += cod_vnd! - fee_total_vnd!;
    group.lines.push({
      row_number: l.row_number,
      waybill: waybill!,
      cod_vnd: cod_vnd!,
      fee_total_vnd: fee_total_vnd!,
    });
    groups.set(batch_ref!, group);
  }
  for (const g of groups.values()) {
    if (g.net_vnd < 0n) conflict('BATCH_NET_NEGATIVE', 'Phí của lô lớn hơn tiền thu hộ');
    if (g.net_vnd > MAX_VND) corrupt();
  }
  return [...groups.values()];
}

/**
 * D25: decides each batch before anything is written (all or nothing). A new reference is created;
 * a reference promoted from an older revision is superseded; a newer revision, a batch registered
 * by hand or a batch in another period refuses the whole promotion.
 */
export function planBatches(
  groups: BatchGroup[],
  held: HeldBatch[],
  revision: number,
  periodId: string
): BatchPlan[] {
  const byRef = new Map(held.map((h) => [h.external_batch_ref, h]));
  return groups.map((g) => {
    const h = byRef.get(g.batch_ref) ?? null;
    if (!h) return { ...g, held: null };
    if (h.source_import_id === null || h.source_revision === null) {
      return conflict('BATCH_EXISTS', 'Mã lô đã được tạo thủ công cho tài khoản hãng này');
    }
    if (h.source_revision >= revision) {
      return conflict('REVISION_SUPERSEDED', 'Lô đã được cập nhật từ bảng kê mới hơn');
    }
    if (h.period_id !== periodId) {
      return conflict('BATCH_IN_OTHER_PERIOD', 'Lô thuộc một kỳ đối soát khác');
    }
    return { ...g, held: h };
  });
}

/** The answer line of one planned batch. */
export function promotedBatch(plan: BatchPlan, batchId: string): CarrierStatementPromotedBatch {
  return {
    settlement_batch_id: batchId,
    external_batch_ref: plan.batch_ref,
    line_count: plan.lines.length,
    carrier_reported_amount_vnd: Number(plan.net_vnd),
    outcome: plan.held ? 'SUPERSEDED' : 'CREATED',
    superseded_import_id: plan.held?.source_import_id ?? null,
  };
}
