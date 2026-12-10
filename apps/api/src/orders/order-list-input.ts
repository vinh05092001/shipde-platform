import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';

/** GET /orders query keys. Anything else fails closed. */
const KEYS = new Set([
  'page',
  'page_size',
  'source_order_code',
  'recipient_phone',
  'recipient_name',
  'created_from',
  'created_to',
]);
const PAGE = /^[1-9]\d{0,5}$/;
const PHONE = /^(?:\+84|0)(\d{9,10})$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** LIKE wildcards and its escape character: a name filter is matched literally or not at all. */
const LIKE_SPECIAL = /[%_\\]/;
/** Calendar dates are Vietnam days (UTC+07:00, no daylight saving). */
const VN_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

export type OrderListQuery = {
  page: number;
  page_size: number;
  source_order_code?: string;
  /** Both stored forms of one number: `0…` and `+84…`. */
  recipient_phones?: string[];
  recipient_name?: string;
  created_from?: Date;
  /** Exclusive upper bound: the start of the day after `created_to`. */
  created_before?: Date;
};

function codePoints(value: string) {
  return [...value].length;
}

/**
 * A real calendar date in YYYY-MM-DD, years 0001-9999; `2026-02-30` fails the round trip. The year
 * is set with setUTCFullYear because Date.UTC maps years 0-99 to 1900-1999.
 */
export function dayStart(value: string): number | null {
  const match = DATE.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  if (year === 0) return null;
  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, day);
  const same =
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day;
  return same ? utc.getTime() - VN_OFFSET_MS : null;
}

/**
 * Parses the list query. Every value is type-checked before any pattern runs (a repeated key arrives
 * as an array), and all problems are reported in one 400. Submitted values are never echoed.
 */
export function orderListQuery(raw: Record<string, unknown>): OrderListQuery {
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, message: string) => errors.push({ field, code: 'INVALID', message });
  if (Object.keys(raw).some((key) => !KEYS.has(key))) fail('query', 'Có tham số không được hỗ trợ');
  const text = (key: string) => {
    const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (value === undefined) return undefined;
    if (typeof value === 'string' && value.trim() !== '') return value;
    fail(key, 'Giá trị không hợp lệ');
    return undefined;
  };
  const int = (key: string, fallback: number, max: number) => {
    const value = text(key);
    if (value === undefined) return fallback;
    if (PAGE.test(value) && Number(value) <= max) return Number(value);
    fail(key, `Phải là số nguyên từ 1 đến ${max}`);
    return fallback;
  };
  const query: OrderListQuery = {
    page: int('page', 1, 100000),
    page_size: int('page_size', 50, 200),
  };

  const code = text('source_order_code');
  if (code !== undefined && codePoints(code) > 128) fail('source_order_code', 'Tối đa 128 ký tự');
  else if (code !== undefined) query.source_order_code = code;

  // maxLength 32 applies to the value as sent, before spaces, dots and dashes are removed.
  const sent = text('recipient_phone');
  const phone = sent !== undefined && codePoints(sent) <= 32 ? sent.replace(/[\s.-]/g, '') : null;
  const digits = phone ? PHONE.exec(phone)?.[1] : undefined;
  if (sent !== undefined && digits === undefined) fail('recipient_phone', 'Sai định dạng');
  else if (digits !== undefined) query.recipient_phones = [`0${digits}`, `+84${digits}`];

  const name = text('recipient_name')?.trim().normalize('NFC');
  if (name !== undefined && (codePoints(name) < 2 || codePoints(name) > 255))
    fail('recipient_name', 'Từ 2 đến 255 ký tự');
  else if (name !== undefined && LIKE_SPECIAL.test(name))
    fail('recipient_name', 'Không dùng ký tự %, _ hoặc \\');
  else if (name !== undefined) query.recipient_name = name;

  const fromRaw = text('created_from');
  const toRaw = text('created_to');
  const from = fromRaw === undefined ? undefined : dayStart(fromRaw);
  const to = toRaw === undefined ? undefined : dayStart(toRaw);
  if (from === null) fail('created_from', 'Phải là ngày YYYY-MM-DD');
  if (to === null) fail('created_to', 'Phải là ngày YYYY-MM-DD');
  if (typeof from === 'number' && typeof to === 'number' && from > to)
    fail('created_to', 'Phải từ created_from trở đi');
  if (typeof from === 'number') query.created_from = new Date(from);
  if (typeof to === 'number') query.created_before = new Date(to + DAY_MS);

  if (errors.length)
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Tham số danh sách đơn hàng không hợp lệ',
      false,
      undefined,
      errors
    );
  return query;
}
