import { CanonicalApiException } from '../auth/auth.service';

/** D16: why an exact-reference link is removed. */
export const UNLINK_REASONS = ['WRONG_BATCH', 'WRONG_REFERENCE', 'DUPLICATE', 'OTHER'] as const;
export type UnlinkReason = (typeof UNLINK_REASONS)[number];

export interface UnlinkInput {
  reason_code: UnlinkReason;
  /** NFC, 1…UNLINK_NOTE_MAX code points, not blank, no control characters. */
  note: string;
}

export const UNLINK_NOTE_MAX = 500;
const KEYS = new Set(['reason_code', 'note']);

type Field = { field: string; code: string; message: string };

/**
 * Strict body for `POST /api/v1/bank-reference-matches/{id}/unlink` (D16). Field errors name the
 * field and a code, never the submitted value.
 */
export function unlinkInput(body: unknown): UnlinkInput {
  const fields: Field[] = [];
  const fail = (): never => {
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu gỡ liên kết không hợp lệ',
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
  const reason = UNLINK_REASONS.find((code) => code === record.reason_code);
  if (reason === undefined) {
    fields.push({
      field: 'reason_code',
      code: record.reason_code === undefined ? 'REQUIRED' : 'INVALID_VALUE',
      message: 'Lý do gỡ liên kết không thuộc danh sách',
    });
  }
  const raw = record.note;
  const note = typeof raw === 'string' ? raw.normalize('NFC') : '';
  if (
    typeof raw !== 'string' ||
    !note.trim() ||
    [...note].length > UNLINK_NOTE_MAX ||
    /\p{Cc}/u.test(note)
  ) {
    fields.push({
      field: 'note',
      code:
        raw === undefined || (typeof raw === 'string' && !note.trim())
          ? 'REQUIRED'
          : 'INVALID_VALUE',
      message: `Ghi chú bắt buộc, tối đa ${UNLINK_NOTE_MAX} ký tự, không có ký tự điều khiển`,
    });
  }
  if (fields.length) fail();
  return { reason_code: reason as UnlinkReason, note };
}
