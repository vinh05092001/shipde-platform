import { CanonicalApiException } from '../auth/auth.service';

/**
 * FEAT-BNK-03 A1 (pure): a confirmed allocation moves part of an inbound bank line to one carrier
 * settlement batch. Neither side may be over-allocated (BR-BNK-02, BR-BNK-03).
 */

export interface AllocationTotals {
  /** The bank line's amount. */
  line_amount_vnd: number;
  /** Already allocated from the line, every batch. */
  line_allocated_vnd: number;
  /** The batch's net transfer: COD minus fees of its latest STAGED revision. */
  batch_net_vnd: number;
  /** Already allocated to the batch, every bank line. */
  batch_allocated_vnd: number;
}

export type AllocationRefusal = 'LINE_OVER_ALLOCATED' | 'BATCH_OVER_ALLOCATED';

/**
 * D5: the new amount must fit what is left on the line and what is left to pay on the batch. The
 * comparison subtracts instead of adding, so no sum can leave the safe integer range. A batch with
 * a net of zero or less has nothing left to receive.
 */
export function refuseAllocation(amount: number, t: AllocationTotals): AllocationRefusal | null {
  if (amount > t.line_amount_vnd - t.line_allocated_vnd) return 'LINE_OVER_ALLOCATED';
  if (amount > t.batch_net_vnd - t.batch_allocated_vnd) return 'BATCH_OVER_ALLOCATED';
  return null;
}

const MESSAGES: Record<AllocationRefusal, string> = {
  LINE_OVER_ALLOCATED: 'Tổng phân bổ vượt quá số tiền của giao dịch ngân hàng',
  BATCH_OVER_ALLOCATED: 'Tổng phân bổ vượt quá số tiền hãng phải chuyển cho bảng kê',
};

export function refused(code: AllocationRefusal): never {
  throw new CanonicalApiException(409, code, MESSAGES[code], false);
}

/**
 * D8: a BIGINT becomes a JSON number only inside the safe integer range. A batch net may be
 * negative (fees above COD); line amounts and sums of positive links never are. Anything else is a
 * stored-data fault: 500, not retryable, fail closed.
 */
export function safeVnd(value: bigint | null, allowNegative = false): number {
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (typeof value !== 'bigint' || value < (allowNegative ? -max : 0n) || value > max) {
    throw new CanonicalApiException(
      500,
      'INTERNAL_ERROR',
      'Số tiền lưu trữ vượt giới hạn xử lý',
      false
    );
  }
  return Number(value);
}
