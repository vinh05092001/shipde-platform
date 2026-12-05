import type { CarrierCode } from '@shipde/contracts';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { carrierCode } from './resolve-query';

export interface UnmappedQueueQuery {
  /** Null lists every carrier. */
  carrierCode: CarrierCode | null;
  page: number;
  pageSize: number;
}

const KNOWN = new Set(['carrier_code', 'page', 'page_size']);
/** A decimal count without sign, leading zero, spaces or exponent. */
const COUNT = /^[1-9]\d{0,5}$/;
const MAX_PAGE = 100_000;
const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;

const fieldError = (field: string, code: string, message: string): CanonicalFieldError => ({
  field,
  code,
  message,
});

const countUpTo = (max: number) => (v: string) => COUNT.test(v) && Number(v) <= max;

/**
 * D15: validates the queue read. Every value is type-checked before any pattern is applied; errors
 * name the field and reason only, and values and unknown parameter names are never echoed.
 */
export function parseUnmappedQueueQuery(
  query: Record<string, unknown>
):
  | { query: UnmappedQueueQuery; fields?: undefined }
  | { query?: undefined; fields: CanonicalFieldError[] } {
  const fields: CanonicalFieldError[] = [];
  if (Object.keys(query).some((key) => !KNOWN.has(key))) {
    fields.push(fieldError('query', 'UNKNOWN_FIELD', 'Tham số không được hỗ trợ'));
  }
  const read = (name: string, valid: (v: string) => boolean): string | null => {
    const value = query[name];
    if (value === undefined) return null;
    if (typeof value !== 'string') {
      fields.push(fieldError(name, 'INVALID_TYPE', 'Tham số phải là một giá trị đơn'));
      return null;
    }
    if (!valid(value)) {
      fields.push(fieldError(name, 'INVALID_FORMAT', 'Giá trị không đúng định dạng'));
      return null;
    }
    return value;
  };
  const carrier = read('carrier_code', (v) => carrierCode(v) !== null);
  const page = read('page', countUpTo(MAX_PAGE));
  const pageSize = read('page_size', countUpTo(MAX_PAGE_SIZE));
  if (fields.length > 0) return { fields };
  return {
    query: {
      carrierCode: carrier === null ? null : carrierCode(carrier),
      page: page === null ? 1 : Number(page),
      pageSize: pageSize === null ? DEFAULT_PAGE_SIZE : Number(pageSize),
    },
  };
}

/** 400 naming the invalid parameters only (D15). */
export function invalidQueueQuery(fields: CanonicalFieldError[]) {
  return new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số truy vấn hàng đợi không hợp lệ',
    false,
    undefined,
    fields
  );
}
