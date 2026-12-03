import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { normalizeSourceOrderId } from './source-order-match';

/**
 * D2: normalization version 1, the same rule FEAT-IMP-04 applies to statement waybills: surrounding
 * whitespace is dropped and ASCII letters are upper-cased; inner characters are never removed or
 * rewritten. A waybill is 1–64 characters of `A–Z a–z 0–9 . _ / -` starting with a letter or digit.
 */
export const WAYBILL_NORMALIZATION_VERSION = 1;
const WAYBILL = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const QUERY_KEYS = new Set(['carrier_account_id', 'waybill', 'source_order_id']);

/** The normalized waybill, or null when the value is not a waybill at all. */
export function normalizeWaybill(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return WAYBILL.test(trimmed) ? trimmed.toUpperCase() : null;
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
 * key. Field errors name the field and a code, never the value.
 */
export function matchQuery(query: Record<string, unknown>): MatchQuery {
  const fields: { field: string; code: string; message: string }[] = [];
  for (const key of Object.keys(query))
    if (!QUERY_KEYS.has(key))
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
  const order = Object.hasOwn(query, 'source_order_id') ? query.source_order_id : undefined;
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
