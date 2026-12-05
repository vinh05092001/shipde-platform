import type { FindingCaseRecovery } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { vnd } from './case-view';

/** RBAC matrix "Allocate bank receipt": an installment spends part of a bank line (D18). */
export const RECOVERY_PERMISSION = 'reconciliation:allocate_bank_receipt';

/** The states an installment may be recorded in (D16). */
export const RECOVERABLE_STATES: ReadonlySet<string> = new Set([
  'ACCEPTED_UNPAID',
  'PARTIALLY_RECOVERED',
]);

export type RecoveryInput = { bank_line_id: string; amount_vnd: bigint };

type Field = { field: string; code: string; message: string };

function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Khoản thu hồi không hợp lệ',
    false,
    undefined,
    fields
  );
}

/**
 * D20: exactly `bank_line_id` (a UUID) and `amount_vnd` (a whole VND amount of at least 1). Field
 * errors name a known field (or `body`) and a code; no submitted value is echoed.
 */
export function recoveryInput(body: unknown): RecoveryInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return invalid([
      { field: 'body', code: 'REQUIRED', message: 'Cần nội dung JSON dạng đối tượng' },
    ]);
  const record = body as Record<string, unknown>;
  const fields: Field[] = [];
  if (Object.keys(record).some((key) => key !== 'bank_line_id' && key !== 'amount_vnd'))
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  const line = Object.hasOwn(record, 'bank_line_id') ? record.bank_line_id : undefined;
  if (line === undefined)
    fields.push({
      field: 'bank_line_id',
      code: 'REQUIRED',
      message: 'Thiếu dòng sao kê ngân hàng',
    });
  else if (typeof line !== 'string' || !isUuid(line))
    fields.push({ field: 'bank_line_id', code: 'INVALID_FORMAT', message: 'Mã dòng không hợp lệ' });
  const amount = Object.hasOwn(record, 'amount_vnd') ? record.amount_vnd : undefined;
  if (amount === undefined)
    fields.push({ field: 'amount_vnd', code: 'REQUIRED', message: 'Thiếu số tiền' });
  else if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1)
    fields.push({
      field: 'amount_vnd',
      code: 'INVALID_AMOUNT',
      message: 'Cần số nguyên VND dương',
    });
  if (fields.length) return invalid(fields);
  return { bank_line_id: (line as string).toLowerCase(), amount_vnd: BigInt(amount as number) };
}

/** The bank line as the installment needs it (D15); amounts are integer VND. */
export type EvidenceLine = {
  amount_vnd: bigint | null;
  posted_at: Date | null;
  direction: string | null;
  status: string;
  is_duplicate: boolean;
  import_status: string;
};

export type RecoveryTotals = {
  /** FEAT-BNK-03 allocations plus every case installment already on the line. */
  lineSpent: bigint;
  /** Every installment already recorded on this case. */
  caseRecovered: bigint;
};

function conflict(code: string, message: string): never {
  throw new CanonicalApiException(409, code, message, false);
}

/**
 * D15/D16: the state an installment of `amount` moves the case to, and its new received total.
 * Every refusal is thrown before anything is written.
 */
export function nextRecovery(
  status: string,
  accepted: bigint | null,
  line: EvidenceLine,
  totals: RecoveryTotals,
  amount: bigint
): { status: 'PARTIALLY_RECOVERED' | 'RECOVERED_FULL'; received: bigint } {
  if (!RECOVERABLE_STATES.has(status))
    conflict('CASE_NOT_RECOVERABLE', 'Chỉ ghi khoản thu hồi cho hồ sơ đã chấp nhận, chưa thu đủ');
  if (accepted === null || accepted <= 0n)
    conflict('ACCEPTED_AMOUNT_MISSING', 'Hồ sơ chưa có số tiền hãng chấp nhận');
  if (
    line.import_status !== 'STAGED' ||
    line.status === 'ERROR' ||
    line.is_duplicate ||
    line.direction !== 'CREDIT' ||
    line.amount_vnd === null ||
    line.posted_at === null
  )
    conflict('LINE_NOT_ELIGIBLE', 'Chỉ dùng giao dịch nhận tiền hợp lệ, không trùng lặp');
  if (totals.lineSpent + amount > line.amount_vnd)
    conflict('LINE_AMOUNT_EXCEEDED', 'Số tiền vượt phần còn lại của giao dịch ngân hàng');
  const received = totals.caseRecovered + amount;
  if (received > accepted)
    conflict('RECOVERY_EXCEEDS_ACCEPTED', 'Tổng thu hồi vượt số tiền hãng chấp nhận');
  return { status: received === accepted ? 'RECOVERED_FULL' : 'PARTIALLY_RECOVERED', received };
}

export const RECOVERY_SELECT = {
  id: true,
  bank_line_id: true,
  amount_vnd: true,
  received_at: true,
  recorded_by: true,
  recorded_at: true,
} as const;

export type RecoveryRow = {
  id: string;
  bank_line_id: string;
  amount_vnd: bigint;
  received_at: Date;
  recorded_by: string;
  recorded_at: Date;
};

/** Ids, the amount and times only: no bank transaction id, reference or counterparty (D21). */
export function recoveryView(row: RecoveryRow): FindingCaseRecovery {
  return {
    id: row.id,
    bank_line_id: row.bank_line_id,
    amount_vnd: vnd(row.amount_vnd),
    received_at: row.received_at.toISOString(),
    recorded_by: row.recorded_by,
    recorded_at: row.recorded_at.toISOString(),
  };
}
