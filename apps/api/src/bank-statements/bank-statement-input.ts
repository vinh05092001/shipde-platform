import { CanonicalApiException } from '../auth/auth.service';

export interface BankStatementInput {
  file_name: string;
  /** The exact uploaded file bytes (D4). */
  bytes: Buffer;
}

const KEYS = new Set(['file_name', 'content_base64']);
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

type Field = { field: string; code: string; message: string };

export function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu nhập sao kê ngân hàng không hợp lệ',
    false,
    undefined,
    fields
  );
}

/** Canonical base64 only: `Buffer.from` silently skips invalid characters, so round-trip it. */
export function decodeBase64(value: string): Buffer | null {
  if (!value || value.length % 4 !== 0 || !BASE64.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length && bytes.toString('base64') === value ? bytes : null;
}

/**
 * Strict body for `POST /api/v1/bank-statements/imports` (D4). Field errors name the field and a
 * code, never the submitted value. The shop comes only from the session.
 */
export function bankStatementInput(body: unknown): BankStatementInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    invalid([{ field: 'body', code: 'INVALID_TYPE', message: 'Cần một đối tượng JSON' }]);
  }
  const record = body as Record<string, unknown>;
  const fields: Field[] = [];
  if (Object.keys(record).some((k) => !KEYS.has(k))) {
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  }
  const { file_name: name, content_base64: content } = record;
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (
    // OpenAPI minLength 5: at least one character before `.csv`.
    [...trimmed].length < 5 ||
    [...trimmed].length > 255 ||
    // The control check reads the name as sent: trimming first would hide a tab at either end.
    (typeof name === 'string' && CONTROL.test(name)) ||
    /[\\/]/.test(trimmed) ||
    !trimmed.toLowerCase().endsWith('.csv')
  ) {
    fields.push({
      field: 'file_name',
      code: 'INVALID_FORMAT',
      message: 'Tên tệp .csv, tối đa 255 ký tự',
    });
  }
  const bytes = typeof content === 'string' ? decodeBase64(content) : null;
  if (!bytes) {
    fields.push({
      field: 'content_base64',
      code: typeof content === 'string' && content ? 'INVALID_FORMAT' : 'REQUIRED',
      message: 'Cần nội dung tệp mã hóa base64',
    });
  }
  if (fields.length) invalid(fields);
  return { file_name: trimmed, bytes: bytes! };
}
