import { CanonicalApiException } from '../auth/auth.service';

const FIELDS = ['page', 'page_size'];
/** A key shaped like a field name is reported as itself; any other text could carry data. */
const KEY_NAME = /^[a-z_][a-z\d_]{0,63}$/i;

export type ExpectedReturnsQuery = { page: number; page_size: number };

// Field names only: submitted values never enter an error body.
function invalid(field: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Bộ lọc danh sách hàng hoàn chờ nhận không hợp lệ',
    false,
    undefined,
    [{ field, code: 'INVALID_VALUE', message: 'Kiểm tra trường này' }]
  );
}

/** A decimal integer written without sign or leading zero, within 1..max; absent means fallback. */
function bounded(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

/**
 * D4: strict query. Known keys only, each once (a repeated key arrives as an array and is refused);
 * page 1..100000 (default 1), page_size 1..200 (default 50).
 */
export function expectedReturnsQuery(query: unknown): ExpectedReturnsQuery {
  const q = (query ?? {}) as Record<string, unknown>;
  if (typeof q !== 'object' || Array.isArray(q)) invalid('query');
  const unknown = Object.keys(q).find((key) => !FIELDS.includes(key));
  // D6: an unknown key is named in fields[0].field; its value is never echoed.
  if (unknown !== undefined) invalid(KEY_NAME.test(unknown) ? unknown : 'query');
  return {
    page: bounded(q.page, 1, 100000, 'page'),
    page_size: bounded(q.page_size, 50, 200, 'page_size'),
  };
}
