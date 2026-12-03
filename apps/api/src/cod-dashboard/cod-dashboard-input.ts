import type { CarrierCodeEnum } from '@prisma/client';
import { normalizeCarrierCode } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** D4: dashboard dates are Vietnam calendar days (UTC+7, no daylight saving). */
const OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** D4: without `from`, the window is the 30 days ending on `to`; at most 92 days per read. */
export const DEFAULT_DAYS = 30;
export const MAX_DAYS = 92;

const CARRIERS: readonly CarrierCodeEnum[] = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'];
const KEYS = new Map([
  ['from', true],
  ['to', true],
  ['carrier_code', true],
]);
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

type Field = { field: string; code: string; message: string };

/** Inclusive Vietnam dates and the half-open instant range [start, end) they cover. */
export type DashboardQuery = {
  from: string;
  to: string;
  start: Date;
  end: Date;
  carrier_code?: CarrierCodeEnum;
};

// Field names only: submitted values never enter an error body.
function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số bảng COD không hợp lệ',
    false,
    undefined,
    fields
  );
}

/** Midnight UTC of a strict YYYY-MM-DD calendar date, or null (Feb 30 never rolls over). */
function dayNumber(value: unknown): number | null {
  // Type first: a repeated parameter arrives as an array and never reaches the pattern.
  const m = typeof value === 'string' ? DATE.exec(value) : null;
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // setUTCFullYear, not Date.UTC: Date.UTC maps years 0-99 to 1900-1999.
  const back = new Date(0);
  back.setUTCFullYear(year, month - 1, day);
  if (
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month - 1 ||
    back.getUTCDate() !== day
  )
    return null;
  return back.getTime();
}

/** D4: the earliest date the window may cover; a default `from` never reaches before it. */
const FIRST_DAY = (() => {
  const d = new Date(0);
  d.setUTCFullYear(0, 0, 1);
  return d.getTime();
})();

/**
 * D4: the instants Prisma's DateTime filter accepts (RFC 3339 needs a four-digit year). No row can
 * lie outside them, so clamping the [start, end) bounds never changes which rows match.
 */
const FIRST_INSTANT = FIRST_DAY;
const LAST_INSTANT = Date.parse('9999-12-31T23:59:59.999Z');
const instant = (ms: number) => new Date(Math.min(LAST_INSTANT, Math.max(FIRST_INSTANT, ms)));

/**
 * `YYYY-MM-DD` of a UTC midnight, built from its parts: `toISOString` expands years outside
 * 0000-9999 to `±YYYYYY`, which is not an OpenAPI `format: date`, so those fail closed instead.
 */
export function isoDay(ms: number): string {
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  if (!Number.isInteger(year) || year < 0 || year > 9999)
    throw new Error('dashboard date outside 0000-9999');
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  return `${pad(year, 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`;
}

/**
 * D4: closed key set. `to` defaults to today in Vietnam and `from` to the 30 days ending on `to`
 * (never before 0000-01-01);
 * `from` after `to`, a start in the future or a window over 92 days is a 400 naming the field.
 * Carrier aliases (VTP, JT_EXPRESS) normalize like every CarrierCode input; the membership check
 * also refuses inherited keys the shared alias map would otherwise return.
 */
export function dashboardQuery(query: Record<string, unknown>, now: Date): DashboardQuery {
  const fields: Field[] = [];
  if (Object.keys(query).some((key) => !KEYS.has(key)))
    fields.push({
      field: 'query',
      code: 'UNKNOWN_FIELD',
      message: 'Chỉ nhận from, to, carrier_code',
    });
  const days: Partial<Record<'from' | 'to', number>> = {};
  for (const key of ['from', 'to'] as const) {
    if (query[key] === undefined) continue;
    const ms = dayNumber(query[key]);
    if (ms === null)
      fields.push({ field: key, code: 'INVALID_DATE', message: 'Dùng ngày dạng YYYY-MM-DD' });
    else days[key] = ms;
  }
  const raw = query.carrier_code;
  const carrier = raw === undefined ? undefined : normalizeCarrierCode(raw as string);
  if (raw !== undefined && !(CARRIERS as readonly unknown[]).includes(carrier))
    fields.push({ field: 'carrier_code', code: 'INVALID_VALUE', message: 'Kiểm tra trường này' });
  if (fields.length) invalid(fields);
  const today = Math.floor((now.getTime() + OFFSET_MS) / DAY_MS) * DAY_MS;
  const last = days.to ?? today;
  // D4: the 30-day default is clamped at 0000-01-01 so it never yields a year before 0000.
  const first = days.from ?? Math.max(FIRST_DAY, last - (DEFAULT_DAYS - 1) * DAY_MS);
  if (first > last)
    invalid([{ field: 'from', code: 'AFTER_TO', message: 'Ngày bắt đầu sau ngày kết thúc' }]);
  if (first > today)
    invalid([{ field: 'from', code: 'IN_FUTURE', message: 'Ngày bắt đầu ở tương lai' }]);
  if ((last - first) / DAY_MS + 1 > MAX_DAYS)
    invalid([{ field: 'to', code: 'RANGE_TOO_LONG', message: 'Tối đa 92 ngày mỗi lần xem' }]);
  return {
    from: isoDay(first),
    to: isoDay(last),
    // 0000-01-01 in Vietnam starts at -000001-12-31T17:00Z, which Prisma cannot parse.
    start: instant(first - OFFSET_MS),
    end: instant(last + DAY_MS - OFFSET_MS),
    carrier_code: carrier as CarrierCodeEnum | undefined,
  };
}
