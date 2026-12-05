import { CanonicalApiException } from '../auth/auth.service';

/** D15: why a confirmed link is reversed. */
export const REVERSAL_REASONS = [
  'WRONG_BATCH',
  'WRONG_AMOUNT',
  'WRONG_LINE',
  'DUPLICATE',
  'OTHER',
] as const;
export type ReversalReason = (typeof REVERSAL_REASONS)[number];

export interface ReversalInput {
  reason_code: ReversalReason;
  /** NFC, 1…NOTE_MAX code points, not blank, no control characters. */
  note: string;
}

export const NOTE_MAX = 500;
const KEYS = new Set(['reason_code', 'note']);

type Field = { field: string; code: string; message: string };

/**
 * Strict body for `POST /api/v1/bank-allocations/{id}/reverse` (D15). Field errors name the field
 * and a code, never the submitted value.
 */
export function reversalInput(body: unknown): ReversalInput {
  const fields: Field[] = [];
  const fail = (): never => {
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu hủy phân bổ không hợp lệ',
      false,
      undefined,
      fields
    );
  };
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    fields.push({ field: 'body', code: 'INVALID_TYPE', message: 'Cần một đối tượng JSON' });
    fail();
  }
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((k) => !KEYS.has(k))) {
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  }
  const reason = REVERSAL_REASONS.find((code) => code === record.reason_code);
  if (reason === undefined) {
    fields.push({
      field: 'reason_code',
      code: record.reason_code === undefined ? 'REQUIRED' : 'INVALID_VALUE',
      message: 'Lý do hủy phân bổ không thuộc danh sách',
    });
  }
  const raw = record.note;
  const note = typeof raw === 'string' ? raw.normalize('NFC') : '';
  if (
    typeof raw !== 'string' ||
    !note.trim() ||
    [...note].length > NOTE_MAX ||
    /\p{Cc}/u.test(note)
  ) {
    fields.push({
      field: 'note',
      code:
        raw === undefined || (typeof raw === 'string' && !note.trim())
          ? 'REQUIRED'
          : 'INVALID_VALUE',
      message: `Ghi chú bắt buộc, tối đa ${NOTE_MAX} ký tự, không có ký tự điều khiển`,
    });
  }
  if (fields.length) fail();
  return { reason_code: reason as ReversalReason, note };
}
