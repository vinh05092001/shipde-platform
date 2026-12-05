import { createHash } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

export type RedeliveryInput = { version: number; confirmed: true };
export type FieldError = { field: string; code: string; message: string };

const KEYS = new Set(['version', 'confirmed']);
/**
 * exception_cases.version is a PostgreSQL integer. A stored case may hold this value, so the request
 * accepts it; the carrier command refuses a case at it (D9) instead of overflowing on version + 1.
 */
export const MAX_VERSION = 2_147_483_647;

export function invalid(fields: FieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu không hợp lệ',
    false,
    undefined,
    fields
  );
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * D2: the command is exactly `version` (the case version the caller confirmed, 1..2^31-1) and
 * `confirmed: true`. Anything else is 400 naming the field, never echoing the value.
 */
export function redeliveryInput(body: unknown): RedeliveryInput {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    invalid([{ field: 'body', code: 'REQUIRED', message: 'Cần nội dung JSON dạng đối tượng' }]);
  const record = body as Record<string, unknown>;
  const fields: FieldError[] = [];
  if (Object.keys(record).some((key) => !KEYS.has(key)))
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  const version = record.version;
  if (
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    version > MAX_VERSION
  )
    fields.push({ field: 'version', code: 'INVALID', message: 'Phải là số nguyên từ 1' });
  if (record.confirmed !== true)
    fields.push({
      field: 'confirmed',
      code: 'CONFIRMATION_REQUIRED',
      message: 'Cần xác nhận yêu cầu giao lại',
    });
  if (fields.length) invalid(fields);
  return { version: version as number, confirmed: true };
}

/**
 * D2: Idempotency-Key is 16..128 code points, not blank. Only its SHA-256 is stored or compared, so
 * the client's text never reaches the database or the audit trail.
 */
export function keyHash(key: unknown): string {
  const length = typeof key === 'string' ? [...key].length : 0;
  if (typeof key !== 'string' || !key.trim() || length < 16 || length > 128)
    invalid([
      { field: 'Idempotency-Key', code: 'INVALID', message: 'Cần khóa từ 16 đến 128 ký tự' },
    ]);
  return sha256(key);
}

/** The request fingerprint: the case and the confirmed version, in a fixed order. */
export function requestHash(case_id: string, input: RedeliveryInput): string {
  return sha256(JSON.stringify([case_id, input.version, input.confirmed]));
}

/** A case id from the path: a UUID in any case, else null (answered 404, never 400). */
export function caseId(raw: unknown): string | null {
  return isUuid(raw) ? raw.toLowerCase() : null;
}
