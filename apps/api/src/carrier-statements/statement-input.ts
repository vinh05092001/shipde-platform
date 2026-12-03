import { CanonicalApiException } from '../auth/auth.service';

export interface StatementImportInput {
  carrier_account_id: string;
  file_name: string;
  content: string;
}

const KEYS = ['carrier_account_id', 'file_name', 'content'] as const;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

type Field = { field: string; code: string; message: string };

export function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu nhập bảng kê không hợp lệ',
    false,
    undefined,
    fields
  );
}

/**
 * Strict body for `POST /api/v1/carrier-statements/imports` (D7). Field errors name the field and
 * a code, never the submitted value. The shop comes only from the session.
 */
export function statementImportInput(body: unknown): StatementImportInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    invalid([{ field: 'body', code: 'INVALID_TYPE', message: 'Cần một đối tượng JSON' }]);
  }
  const record = body as Record<string, unknown>;
  const fields: Field[] = [];
  if (Object.keys(record).some((k) => !(KEYS as readonly string[]).includes(k))) {
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  }
  const { carrier_account_id: account, file_name: name, content } = record;
  if (typeof account !== 'string' || !UUID.test(account)) {
    fields.push({ field: 'carrier_account_id', code: 'INVALID_FORMAT', message: 'Cần mã UUID' });
  }
  // Control characters and lone surrogates are checked on the raw value, before trim can hide them.
  const raw = typeof name === 'string' ? name : '';
  const trimmed = raw.trim();
  if (
    [...trimmed].length < 5 ||
    [...trimmed].length > 255 ||
    CONTROL.test(raw) ||
    LONE_SURROGATE.test(raw) ||
    /[\\/]/.test(trimmed) ||
    !trimmed.toLowerCase().endsWith('.csv')
  ) {
    fields.push({
      field: 'file_name',
      code: 'INVALID_FORMAT',
      message: 'Tên tệp .csv, tối đa 255 ký tự',
    });
  }
  // PostgreSQL JSONB cannot hold U+0000 and UTF-8 cannot encode a lone surrogate: reject, never rewrite.
  if (typeof content !== 'string' || !content.length) {
    fields.push({ field: 'content', code: 'REQUIRED', message: 'Cần nội dung tệp CSV' });
  } else if (content.includes('\u0000') || LONE_SURROGATE.test(content)) {
    fields.push({
      field: 'content',
      code: 'INVALID_CONTENT',
      message: 'Nội dung tệp không hợp lệ',
    });
  }
  if (fields.length) invalid(fields);
  return {
    carrier_account_id: (account as string).toLowerCase(),
    file_name: trimmed,
    content: content as string,
  };
}
