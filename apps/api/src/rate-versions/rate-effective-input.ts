import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from './rate-version-input';

/** FEAT-RATE-04 D2: Vietnam keeps UTC+07:00 all year (no daylight saving). */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const KEYS = new Set(['carrier_account_id', 'service_code', 'date', 'at']);
const SERVICE = /^[A-Z0-9][A-Z0-9_]{0,63}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** RFC 3339 date-time with a mandatory offset; fractions up to nanoseconds. */
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/;

export type DateBasis = 'DATE' | 'INSTANT_VN';

export interface EffectiveQuery {
  carrier_account_id: string;
  service_code: string;
  /** The calendar date the coverage is decided on, `YYYY-MM-DD`. */
  date: string;
  basis: DateBasis;
}

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Điều kiện chọn biểu giá không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

/** A real calendar day (rejects 2027-02-30) in years 1970..9999, as a UTC-midnight timestamp. */
function calendarDay(y: string, m: string, d: string): number | null {
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  if (year < 1970 || month < 1 || month > 12 || day < 1) return null;
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  return back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? ms : null;
}

/** First and last UTC-midnight of the supported range, 1970-01-01 and 9999-12-31. */
const MIN_DAY_MS = Date.UTC(1970, 0, 1);
const MAX_DAY_MS = Date.UTC(9999, 11, 31);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `YYYY-MM-DD` of a timestamp, or null outside 1970..9999: `toISOString` would otherwise give an
 * expanded year (`+010000-01-01`) whose first ten characters are not a date.
 */
function isoDay(ms: number): string | null {
  const day = Math.floor(ms / DAY_MS) * DAY_MS;
  return day < MIN_DAY_MS || day > MAX_DAY_MS ? null : new Date(day).toISOString().slice(0, 10);
}

/** `date`: the calendar date itself; strict `YYYY-MM-DD`. */
export function parseDate(value: string): string | null {
  const m = DATE.exec(value);
  const ms = m ? calendarDay(m[1], m[2], m[3]) : null;
  return ms === null ? null : isoDay(ms);
}

/**
 * `at`: an instant (strict RFC 3339 with offset, real date, hour < 24, minute and second < 60) and
 * the Vietnam calendar date it falls on, so `2027-01-31T17:30:00Z` is 2027-02-01 (D2). A Vietnam
 * date outside 1970..9999 (`9999-12-31T17:00:00Z`, `1970-01-01T00:00:00+14:00`) is rejected.
 */
export function vietnamDateOf(value: string): string | null {
  const m = INSTANT.exec(value);
  if (!m) return null;
  const dayMs = calendarDay(m[1], m[2], m[3]);
  const [hh, mm, ss] = [Number(m[4]), Number(m[5]), Number(m[6])];
  if (dayMs === null || hh > 23 || mm > 59 || ss > 59) return null;
  let offsetMs = 0;
  if (m[7] !== 'Z') {
    const [oh, om] = [Number(m[9]), Number(m[10])];
    if (oh > 23 || om > 59) return null;
    offsetMs = (m[8] === '-' ? -1 : 1) * (oh * 60 + om) * 60_000;
  }
  const utc = dayMs + ((hh * 60 + mm) * 60 + ss) * 1000 - offsetMs;
  return isoDay(utc + VN_OFFSET_MS);
}

/**
 * Strict query for the effective version (D3): closed key set, each key once, exactly one of
 * `date` or `at`. Called only after the caller is authorized, so a denied caller learns nothing.
 */
export function effectiveQuery(query: unknown): EffectiveQuery {
  const q = (query && typeof query === 'object' ? query : {}) as Record<string, unknown>;
  const unknown = Object.keys(q).filter((key) => !KEYS.has(key));
  // Express's simple query parser keeps `date[]=x` as the literal key `date[]`: a bracketed known
  // key is a 400 on that field (D3), like the array or object an extended parser would build.
  for (const key of unknown) {
    const name = key.slice(0, key.indexOf('['));
    if (key.indexOf('[') > 0 && KEYS.has(name)) invalid(name);
  }
  // Reported on `query`: a client-chosen parameter name is never echoed.
  if (unknown.length > 0) invalid('query', 'UNKNOWN_FIELD');
  const text = (key: string) => {
    const v = Object.hasOwn(q, key) ? q[key] : undefined;
    // A repeated or bracketed parameter arrives as an array or object, never as one string.
    if (v !== undefined && typeof v !== 'string') invalid(key);
    return v as string | undefined;
  };
  const account = text('carrier_account_id');
  if (account === undefined) invalid('carrier_account_id', 'REQUIRED');
  if (!isUuid(account)) invalid('carrier_account_id');
  const service = text('service_code');
  if (service === undefined) invalid('service_code', 'REQUIRED');
  if (!SERVICE.test(service)) invalid('service_code');
  const date = text('date');
  const at = text('at');
  if (date !== undefined && at !== undefined) invalid('at', 'CONFLICTING_DATE_BASIS');
  if (date === undefined && at === undefined) invalid('date', 'REQUIRED');
  const day = date !== undefined ? parseDate(date) : vietnamDateOf(at as string);
  if (day === null) invalid(date !== undefined ? 'date' : 'at');
  return {
    carrier_account_id: account.toLowerCase(),
    service_code: service,
    date: day,
    basis: date !== undefined ? 'DATE' : 'INSTANT_VN',
  };
}
