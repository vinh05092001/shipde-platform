import { CARRIER_BOUNDARY_ALIASES, type CarrierCode } from '@shipde/contracts';
import type { CanonicalFieldError } from '../auth/auth.service';

export interface StatusResolveQuery {
  carrierCode: CarrierCode;
  /** Exactly as received: never trimmed, case-folded or normalized (D4). */
  rawStatus: string;
  /** Instant the mapping version in force is selected for. */
  at: Date;
}

/** Same bound as `tracking_status_mappings.raw_status` (VARCHAR(100) counts code points). */
export const RAW_STATUS_MAX_CODE_POINTS = 100;
const KNOWN = new Set(['carrier_code', 'raw_status', 'at']);
// C0 and C1 control characters, DEL and (in `u` mode, unpaired only) surrogate halves.
const NOT_TEXT = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u;
/**
 * RFC 3339 instant with seconds and an explicit zone, at most millisecond precision, so the version
 * selected never depends on server time zone or on Date truncating microseconds (D5).
 */
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-](\d{2}):(\d{2}))$/;

/** Earliest and latest instants whose UTC form is still a four-digit year (0000–9999). */
const MIN_INSTANT = Date.parse('0000-01-01T00:00:00.000Z');
const MAX_INSTANT = Date.parse('9999-12-31T23:59:59.999Z');

/**
 * Rejects impossible calendar values (2026-02-30, 24:00) instead of letting Date roll them over.
 * The round trip sets the year with setUTCFullYear, because Date.UTC reads years 0–99 as 1900–1999.
 */
export function validInstant(value: string): boolean {
  const m = INSTANT.exec(value);
  if (!m) return false;
  const [y, mo, d, h, mi, s, oh, om] = m.slice(1).map(Number);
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
  if (!sameFields || oh > 23 || om > 59) return false;
  // The offset may carry the instant out of 0000–9999 UTC (0000-01-01T00:00:00+01:00).
  const instant = Date.parse(value);
  return Number.isFinite(instant) && instant >= MIN_INSTANT && instant <= MAX_INSTANT;
}

/** Canonical carrier code or a documented boundary alias (CAR-GAP-04), own keys only. */
export function carrierCode(value: string): CarrierCode | null {
  return Object.hasOwn(CARRIER_BOUNDARY_ALIASES, value) ? CARRIER_BOUNDARY_ALIASES[value] : null;
}

/** A raw status is any well-formed, non-blank text of 1–100 code points without controls. */
export function validRawStatus(value: string): boolean {
  const length = [...value].length;
  return (
    length > 0 &&
    length <= RAW_STATUS_MAX_CODE_POINTS &&
    value.trim().length > 0 &&
    !NOT_TEXT.test(value)
  );
}

const fieldError = (field: string, code: string, message: string): CanonicalFieldError => ({
  field,
  code,
  message,
});

/**
 * Validates the resolve query (D5). Every value is type-checked before any pattern is applied.
 * Errors name the field and reason only; values and unknown parameter names are never echoed.
 */
export function parseStatusResolveQuery(
  query: Record<string, unknown>,
  now: Date
):
  | { query: StatusResolveQuery; fields?: undefined }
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
  const carrier = read('carrier_code', true, (v) => carrierCode(v) !== null);
  const rawStatus = read('raw_status', true, validRawStatus);
  const at = read('at', false, validInstant);
  if (fields.length > 0 || carrier === null || rawStatus === null) return { fields };
  return {
    query: {
      carrierCode: carrierCode(carrier) as CarrierCode,
      rawStatus,
      at: at === null ? now : new Date(at),
    },
  };
}
