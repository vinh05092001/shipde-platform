import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';

/** D11: why a person rejects a suggested batch. */
export const REJECT_REASONS = ['WRONG_BATCH', 'WRONG_PAYER', 'NOT_A_SETTLEMENT', 'OTHER'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export type DecisionInput = {
  transaction_id: string;
  carrier_account_id: string;
  batch_ref: string;
} & (
  | { decision: 'CONFIRM'; reason_code: null }
  | { decision: 'REJECT'; reason_code: RejectReason }
);

const KEYS = new Set([
  'transaction_id',
  'carrier_account_id',
  'batch_ref',
  'decision',
  'reason_code',
]);
/** The stored column widths (bank line transaction id, carrier batch reference). */
const MAX_LENGTH = { transaction_id: 128, batch_ref: 64 } as const;

type Field = { field: string; code: string; message: string };

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || !value || value.length > max || /\p{Cc}/u.test(value)) {
    return null;
  }
  return value;
}

/**
 * Strict body for `POST …/match-suggestions/decisions` (D11). Field errors name the field and a
 * code, never the submitted value.
 */
export function decisionInput(body: unknown): DecisionInput {
  const fields: Field[] = [];
  const add = (field: string, value: unknown, message: string) =>
    fields.push({ field, code: value === undefined ? 'REQUIRED' : 'INVALID_VALUE', message });
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    fields.push({ field: 'body', code: 'INVALID_TYPE', message: 'Cần một đối tượng JSON' });
  } else {
    const r = body as Record<string, unknown>;
    if (Object.keys(r).some((k) => !KEYS.has(k))) {
      fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
    }
    const transactionId = text(r.transaction_id, MAX_LENGTH.transaction_id);
    if (transactionId === null)
      add('transaction_id', r.transaction_id, 'Mã giao dịch không hợp lệ');
    const account = typeof r.carrier_account_id === 'string' ? r.carrier_account_id : '';
    if (!UUID.test(account))
      add('carrier_account_id', r.carrier_account_id, 'Tài khoản không hợp lệ');
    const batchRef = text(r.batch_ref, MAX_LENGTH.batch_ref);
    if (batchRef === null) add('batch_ref', r.batch_ref, 'Mã bảng kê không hợp lệ');
    const reason = REJECT_REASONS.find((code) => code === r.reason_code);
    if (r.decision === 'CONFIRM' && r.reason_code !== undefined) {
      fields.push({
        field: 'reason_code',
        code: 'NOT_ALLOWED',
        message: 'Xác nhận không kèm lý do',
      });
    } else if (r.decision === 'REJECT' && reason === undefined) {
      add('reason_code', r.reason_code, 'Lý do từ chối không thuộc danh sách');
    } else if (r.decision !== 'CONFIRM' && r.decision !== 'REJECT') {
      add('decision', r.decision, 'Quyết định phải là CONFIRM hoặc REJECT');
    }
    if (!fields.length) {
      const base = {
        transaction_id: transactionId as string,
        carrier_account_id: account.toLowerCase(),
        batch_ref: batchRef as string,
      };
      return r.decision === 'CONFIRM'
        ? { ...base, decision: 'CONFIRM', reason_code: null }
        : { ...base, decision: 'REJECT', reason_code: reason as RejectReason };
    }
  }
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu quyết định gợi ý khớp không hợp lệ',
    false,
    undefined,
    fields
  );
}
