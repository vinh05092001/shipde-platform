import { CarrierCode } from '@shipde/contracts';
import type { CanonicalFieldError } from '../auth/auth.service';

export type AddressLevel = 'PROVINCE' | 'DISTRICT' | 'WARD';

export interface ResolveQuery {
  carrierCode: CarrierCode;
  province: string;
  district: string | null;
  ward: string | null;
  /** Instant the effective mapping version is selected for. */
  at: Date;
}

/** GSO administrative codes are digit strings; leading zeros are significant ("01"). */
const CODE = /^[0-9]{1,10}$/;
/**
 * RFC 3339 instant with seconds and an explicit zone, so the selected version never depends on
 * server TZ. At most millisecond precision: a finer instant would be truncated by Date and could
 * select the wrong version at a boundary stored with microseconds (D5).
 */
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-](\d{2}):(\d{2}))$/;
const KNOWN = new Set(['carrier_code', 'province_code', 'district_code', 'ward_code', 'at']);
const CARRIERS = new Set<string>(Object.values(CarrierCode));

/** Rejects impossible calendar values (2026-02-30, 24:00) instead of letting Date roll them over. */
export function validInstant(value: string): boolean {
  const m = INSTANT.exec(value);
  if (!m) return false;
  const [y, mo, d, h, mi, s, oh, om] = m.slice(1).map(Number);
  // setUTCFullYear keeps years 0000-0099 literal; Date.UTC would read them as 1900-1999.
  const t = new Date(0);
  t.setUTCFullYear(y, mo - 1, d);
  t.setUTCHours(h, mi, s, 0);
  const sameFields =
    t.getUTCFullYear() === y &&
    t.getUTCMonth() === mo - 1 &&
    t.getUTCDate() === d &&
    t.getUTCHours() === h &&
    t.getUTCMinutes() === mi &&
    t.getUTCSeconds() === s;
  // A "Z" zone leaves the offset groups undefined (NaN), which is a valid zero offset.
  return sameFields && !(oh > 23) && !(om > 59);
}

const fieldError = (field: string, code: string, message: string): CanonicalFieldError => ({
  field,
  code,
  message,
});

/**
 * Validates the resolve query (D5). Errors name the field and reason only; submitted values and
 * unknown parameter names are never echoed.
 */
export function parseResolveQuery(
  query: Record<string, unknown>,
  now: Date
):
  | { query: ResolveQuery; fields?: undefined }
  | { query?: undefined; fields: CanonicalFieldError[] } {
  const fields: CanonicalFieldError[] = [];
  if (Object.keys(query).some((key) => !KNOWN.has(key))) {
    fields.push(fieldError('query', 'UNKNOWN_FIELD', 'Tham số không được hỗ trợ'));
  }
  const read = (name: string, required: boolean, valid: (v: string) => boolean): string | null => {
    const value = query[name];
    if (value === undefined) {
      if (required) fields.push(fieldError(name, 'REQUIRED', 'Thiếu tham số bắt buộc'));
      return null;
    }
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
  const carrier = read('carrier_code', true, (v) => CARRIERS.has(v));
  const province = read('province_code', true, (v) => CODE.test(v));
  const district = read('district_code', false, (v) => CODE.test(v));
  const ward = read('ward_code', false, (v) => CODE.test(v));
  const at = read('at', false, validInstant);
  const instant = at === null ? now : new Date(at);
  // The zone offset can carry a 4-digit local year outside 0000-9999 UTC (9999-12-31T23:30-01:00),
  // which PostgreSQL timestamptz/Prisma cannot take; reject it as a field error, never a 500.
  if (at !== null && !/^\d{4}-/.test(instant.toISOString())) {
    fields.push(fieldError('at', 'INVALID_FORMAT', 'Giá trị không đúng định dạng'));
  }
  if (fields.length > 0 || carrier === null || province === null) return { fields };
  return {
    query: {
      carrierCode: carrier as CarrierCode,
      province,
      district,
      ward,
      at: instant,
    },
  };
}
