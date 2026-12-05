import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { normalizeSourceOrderId } from './source-order-match';

/**
 * D2: normalization version 1, the same rule FEAT-IMP-04 applies to statement waybills: surrounding
 * whitespace is dropped and ASCII letters are upper-cased; inner characters are never removed or
 * rewritten. A waybill is 1–64 characters of `A–Z a–z 0–9 . _ / -` starting with a letter or digit.
 */
export const WAYBILL_NORMALIZATION_VERSION = 1;
/**
 * Every character `String.prototype.trim` strips (ECMAScript WhiteSpace and LineTerminator), so the
 * candidate query's `btrim` drops exactly what v1 drops and never hides a row v1 would keep.
 */
export const WAYBILL_TRIM_CHARS =
  '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a' +
  '\u2028\u2029\u202f\u205f\u3000\ufeff';
const WAYBILL = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const QUERY_KEYS: ReadonlySet<string> = new Set([
  'carrier_account_id',
  'waybill',
  'source_order_id',
]);
/** FEAT-MAT-04 D3: the processing status read takes no `source_order_id`; it is an unknown key there. */
export const STATUS_QUERY_KEYS: ReadonlySet<string> = new Set(['carrier_account_id', 'waybill']);

/** The normalized waybill, or null when the value is not a waybill at all. */
export function normalizeWaybill(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return WAYBILL.test(trimmed) ? trimmed.toUpperCase() : null;
}

/**
 * D3: the query pairs read from the raw request target, not from Express's parsed `req.query`: that
 * parser stops at 1000 parameters, so a key past the limit would silently vanish instead of being
 * refused. A repeated key becomes an array; nothing is dropped, nested or merged.
 */
export function rawQuery(url: string): Record<string, unknown> {
  const query: Record<string, unknown> = Object.create(null);
  const at = url.indexOf('?');
  if (at < 0) return query;
  // The leading `&` keeps URLSearchParams from stripping a second `?`: `??a=1` has the key `?a`.
  for (const [key, value] of new URLSearchParams(`&${url.slice(at + 1)}`)) {
    const seen = query[key];
    query[key] = seen === undefined ? value : [...(Array.isArray(seen) ? seen : [seen]), value];
  }
  return query;
}

export type MatchQuery = {
  carrierAccountId: string;
  waybill: string;
  sourceOrderId: string | null;
};

function invalid(fields: { field: string; code: string; message: string }[]) {
  return new CanonicalApiException(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_ERROR',
    'Tham số tra cứu vận đơn chưa hợp lệ',
    false,
    undefined,
    fields
  );
}

/**
 * D3: exactly one `carrier_account_id` (UUID) and one `waybill`, plus at most one optional
 * `source_order_id` (FEAT-MAT-02); a repeated key arrives as an array and is refused, as is any other
 * key. Field errors name the field and a code, never the value. `keys` narrows the accepted keys
 * (FEAT-MAT-04 passes STATUS_QUERY_KEYS); a key outside it is UNKNOWN_FIELD and never read.
 */
export function matchQuery(
  query: Record<string, unknown>,
  keys: ReadonlySet<string> = QUERY_KEYS
): MatchQuery {
  const fields: { field: string; code: string; message: string }[] = [];
  for (const key of Object.keys(query))
    if (!keys.has(key))
      fields.push({ field: 'query', code: 'UNKNOWN_FIELD', message: 'Tham số không được hỗ trợ' });
  const account = Object.hasOwn(query, 'carrier_account_id') ? query.carrier_account_id : undefined;
  const raw = Object.hasOwn(query, 'waybill') ? query.waybill : undefined;
  if (account === undefined)
    fields.push({ field: 'carrier_account_id', code: 'REQUIRED', message: 'Chọn tài khoản hãng' });
  else if (typeof account !== 'string' || !UUID.test(account))
    fields.push({ field: 'carrier_account_id', code: 'INVALID_FORMAT', message: 'Phải là UUID' });
  if (raw === undefined)
    fields.push({ field: 'waybill', code: 'REQUIRED', message: 'Nhập mã vận đơn' });
  const waybill = normalizeWaybill(raw);
  if (raw !== undefined && waybill === null)
    fields.push({ field: 'waybill', code: 'INVALID_FORMAT', message: 'Mã vận đơn không hợp lệ' });
  const order =
    keys.has('source_order_id') && Object.hasOwn(query, 'source_order_id')
      ? query.source_order_id
      : undefined;
  const sourceOrderId = order === undefined ? null : normalizeSourceOrderId(order);
  if (order !== undefined && sourceOrderId === null)
    fields.push({
      field: 'source_order_id',
      code: 'INVALID_FORMAT',
      message: 'Mã đơn nguồn không hợp lệ',
    });
  if (fields.length > 0) throw invalid(fields);
  return {
    carrierAccountId: (account as string).toLowerCase(),
    waybill: waybill as string,
    sourceOrderId,
  };
}

export type MatchStatus = 'MATCHED' | 'NO_MATCH' | 'AMBIGUOUS';

/**
 * D4: the primary exact rule over the candidates the database returned for one tenant and carrier
 * account. Only rows whose stored code normalizes to exactly the same value count. One such row is
 * MATCHED; none is NO_MATCH; two or more, or a capped (truncated) read, is AMBIGUOUS and never picks
 * one. The rule never guesses: it has no fuzzy, prefix or cross-account fallback.
 */
export function decideExactMatch<T extends { tracking_code: string }>(
  waybill: string,
  rows: T[],
  truncated: boolean
): { status: MatchStatus; shipment: T | null } {
  const exact = rows.filter((row) => normalizeWaybill(row.tracking_code) === waybill);
  if (truncated || exact.length > 1) return { status: 'AMBIGUOUS', shipment: null };
  if (exact.length === 1) return { status: 'MATCHED', shipment: exact[0] };
  return { status: 'NO_MATCH', shipment: null };
}
