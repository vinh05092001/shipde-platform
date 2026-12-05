import { CanonicalApiException } from '../auth/auth.service';

/** D3: report dates are Vietnam calendar days (UTC+7, no daylight saving). */
export const TIME_ZONE = 'Asia/Ho_Chi_Minh';
/** D3: without `from`, the window is the 30 days ending on `to`. */
export const DEFAULT_DAYS = 30;
/** D3: a window spans at most 92 days (one quarter), so one read stays bounded. */
export const MAX_DAYS = 92;
/**
 * D3: the earliest supported report date. Earlier dates (year 0000 among them) are refused, so every
 * instant handed to PostgreSQL is a plain four-digit-year timestamptz. No ceiling is needed: `from`
 * is never after today and a window spans at most 92 days, so `to` stays within today + 91 days.
 */
export const FLOOR_DATE = '1970-01-01';
const FLOOR_MS = 0;

const OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const KEYS = new Set(['from', 'to']);

type Field = { field: string; code: string; message: string };

/** The reporting window: inclusive Vietnam dates and the half-open instant range they cover. */
export type ReportWindow = { from: string; to: string; start: Date; end: Date };

/** Midnight UTC of a strict YYYY-MM-DD calendar date, or null (Feb 30 never rolls over). */
function dayNumber(value: string): number | null {
  const m = DATE.exec(value);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // setUTCFullYear, not Date.UTC: Date.UTC maps years 0-99 to 1900-1999.
  const back = new Date(0);
  back.setUTCFullYear(year, month - 1, day);
  const ms = back.getTime();
  if (
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month - 1 ||
    back.getUTCDate() !== day
  )
    return null;
  return ms;
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Khoảng thời gian báo cáo không hợp lệ',
    false,
    undefined,
    fields
  );
}

/** Reads one optional date parameter: absent, or exactly one strict calendar date string. */
function dateParam(query: Record<string, unknown>, key: 'from' | 'to', fields: Field[]) {
  if (!Object.hasOwn(query, key) || query[key] === undefined) return undefined;
  const value = query[key];
  const ms = typeof value === 'string' ? dayNumber(value) : null;
  if (ms === null)
    fields.push({ field: key, code: 'INVALID_DATE', message: 'Dùng ngày dạng YYYY-MM-DD' });
  else if (ms < FLOOR_MS)
    fields.push({ field: key, code: 'OUT_OF_RANGE', message: 'Chỉ nhận ngày từ 1970-01-01' });
  return ms ?? undefined;
}

/**
 * D3: parses `from` and `to` (inclusive Vietnam dates). `to` defaults to today; `from` defaults to
 * 30 days ending on `to`, clamped to 1970-01-01. Unknown, repeated or malformed parameters, a date
 * before 1970-01-01, `from` after `to`, a window longer than 92 days or one starting after today
 * are a 400 VALIDATION_ERROR naming only fields.
 */
export function reportWindow(query: unknown, now: Date): ReportWindow {
  const q = (query && typeof query === 'object' ? query : {}) as Record<string, unknown>;
  const fields: Field[] = [];
  if (Object.keys(q).some((key) => !KEYS.has(key)))
    fields.push({ field: 'query', code: 'UNKNOWN_PARAMETER', message: 'Chỉ nhận from và to' });
  const from = dateParam(q, 'from', fields);
  const to = dateParam(q, 'to', fields);
  if (fields.length) invalid(fields);
  const today = Math.floor((now.getTime() + OFFSET_MS) / DAY_MS) * DAY_MS;
  const last = to ?? today;
  const first = from ?? Math.max(FLOOR_MS, last - (DEFAULT_DAYS - 1) * DAY_MS);
  if (first > last)
    invalid([{ field: 'from', code: 'AFTER_TO', message: 'Ngày bắt đầu sau ngày kết thúc' }]);
  if (first > today)
    invalid([{ field: 'from', code: 'IN_FUTURE', message: 'Ngày bắt đầu ở tương lai' }]);
  if ((last - first) / DAY_MS + 1 > MAX_DAYS)
    invalid([{ field: 'to', code: 'RANGE_TOO_LONG', message: 'Tối đa 92 ngày mỗi lần xem' }]);
  return {
    from: iso(first),
    to: iso(last),
    start: new Date(first - OFFSET_MS),
    end: new Date(last + DAY_MS - OFFSET_MS),
  };
}
