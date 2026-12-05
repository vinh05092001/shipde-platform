import { CanonicalApiException } from '../auth/auth.service';

/** Instants are whole microseconds since the Unix epoch: the precision of PostgreSQL timestamptz. */
export type Micros = bigint;

const SECOND_US = 1_000_000n;
const DAY_US = 86_400n * SECOND_US;
/** D5: the default window is the last 30 days; no window may exceed 92 days. */
export const DEFAULT_WINDOW_DAYS = 30;
export const MAX_WINDOW_DAYS = 92;
const KEYS = new Set(['from', 'to']);

/** RFC 3339 date-time with an explicit offset; any number of fractional digits; `t`/`z` in either case (RFC 3339 §5.6). */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|([+-])(\d{2}):(\d{2}))$/i;

type Field = { field: string; code: string; message: string };
/**
 * A requested instant exactly as sent: whole microseconds (floor) plus the fractional digits past
 * the sixth, trailing zeros dropped ('' when the instant is a whole microsecond).
 */
export type Instant = { micros: Micros; sub: string };
export type WindowQuery = { from?: Instant; to?: Instant };

function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Khoảng thời gian chưa hợp lệ',
    false,
    undefined,
    fields
  );
}

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Days from 1970-01-01 in the proleptic Gregorian calendar, for any year 0000…9999. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** Instants a UTC RFC 3339 answer can state: years 0000…9999. */
const FIRST_US = BigInt(daysFromCivil(0, 1, 1)) * DAY_US;
const END_US = BigInt(daysFromCivil(10000, 1, 1)) * DAY_US;

/** A real calendar date and clock time (no Feb 30, no second 60) as an exact instant, else null. */
export function parseInstant(text: string): Instant | null {
  const m = RFC3339.exec(text);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const fraction = m[7] ?? '';
  const monthDays = month === 2 && isLeap(year) ? 29 : MONTH_DAYS[month - 1];
  const offsetH = m[8].toUpperCase() === 'Z' ? 0 : Number(m[10]);
  const offsetM = m[8].toUpperCase() === 'Z' ? 0 : Number(m[11]);
  if (month < 1 || month > 12 || day < 1 || day > monthDays) return null;
  if (hour > 23 || minute > 59 || second > 59 || offsetH > 23 || offsetM > 59) return null;
  const sign = m[9] === '-' ? -1 : 1;
  const seconds =
    daysFromCivil(year, month, day) * 86_400 +
    hour * 3600 +
    minute * 60 +
    second -
    sign * (offsetH * 3600 + offsetM * 60);
  const micros = BigInt(fraction.slice(0, 6).padEnd(6, '0'));
  return {
    micros: BigInt(seconds) * SECOND_US + micros,
    sub: fraction.slice(6).replace(/0+$/, ''),
  };
}

/**
 * The SQL bound: the instant rounded UP to a whole microsecond. For the `>= from` and `< to`
 * predicates on a microsecond column that is exactly the requested bound, so no case outside the
 * window counts. Only the predicates use it; order and width are checked on the exact instants.
 */
export function ceilMicros(at: Instant): Micros {
  return at.micros + (at.sub ? 1n : 0n);
}

/** The instant in units of 10^-(6 + digits) seconds; `digits` >= the instant's own sub length. */
function scaled(at: Instant, digits: number): bigint {
  return at.micros * 10n ** BigInt(digits) + BigInt(at.sub.padEnd(digits, '0') || '0');
}

/** RFC 3339 in UTC: milliseconds, plus three more digits only when the instant has them. */
export function formatMicros(at: Micros): string {
  const subMs = ((at % 1000n) + 1000n) % 1000n;
  const iso = new Date(Number((at - subMs) / 1000n)).toISOString();
  return subMs === 0n ? iso : `${iso.slice(0, -1)}${subMs.toString().padStart(3, '0')}Z`;
}

/**
 * A requested instant in UTC RFC 3339, exactly: as `formatMicros`, plus every fractional digit past
 * the sixth when the instant has them. Instants in years 0000-9999 only (`resolveWindow` checks).
 */
export function formatInstant(at: Instant): string {
  if (!at.sub) return formatMicros(at.micros);
  const subSecond = ((at.micros % SECOND_US) + SECOND_US) % SECOND_US;
  const iso = new Date(Number((at.micros - subSecond) / 1000n)).toISOString();
  return `${iso.slice(0, 19)}.${subSecond.toString().padStart(6, '0')}${at.sub}Z`;
}

/** Whole seconds and the microsecond remainder (0…999999), for exact SQL arithmetic. */
export function splitMicros(at: Micros): { seconds: number; micros: number } {
  const micros = ((at % SECOND_US) + SECOND_US) % SECOND_US;
  return { seconds: Number((at - micros) / SECOND_US), micros: Number(micros) };
}

/**
 * Reads `from` and `to` from the raw query string, closed: unknown or repeated keys and values that
 * are not strict RFC 3339 are refused, never ignored. Values are not echoed back.
 */
export function parseWindowQuery(url: string): WindowQuery {
  const at = url.indexOf('?');
  const params = new URLSearchParams(at < 0 ? '' : url.slice(at + 1).split('#')[0]);
  const fields: Field[] = [];
  const seen = new Set<string>();
  const out: WindowQuery = {};
  for (const [key, value] of params) {
    if (!KEYS.has(key)) {
      fields.push({ field: 'query', code: 'UNKNOWN_PARAMETER', message: 'Tham số không hỗ trợ' });
      continue;
    }
    if (seen.has(key)) {
      fields.push({ field: key, code: 'DUPLICATE', message: 'Tham số chỉ được gửi một lần' });
      continue;
    }
    seen.add(key);
    const parsed = parseInstant(value);
    if (parsed === null)
      fields.push({ field: key, code: 'INVALID_DATE_TIME', message: 'Cần thời điểm RFC 3339' });
    else out[key as 'from' | 'to'] = parsed;
  }
  if (fields.length) invalid(fields);
  return out;
}

/**
 * Fills the defaults from the database clock and checks range, order and width on the requested
 * instants exactly (D5). Returns the microsecond bounds (each rounded up), the last microsecond the
 * window counts, and the window as the answer states it (the requested instants in UTC).
 *
 * The range is checked before rounding: a `to` inside 9999-12-31 with digits past the sixth rounds
 * up to 10000-01-01, which is still a valid exclusive SQL bound. The SQL upper predicate is
 * `<= last` (`last` = rounded `to` minus 1 µs, always a 0000-9999 instant), never the rounded value.
 */
export function resolveWindow(query: WindowQuery, now: Micros) {
  const to = query.to ?? { micros: now, sub: '' };
  const from = query.from ?? {
    micros: to.micros - BigInt(DEFAULT_WINDOW_DAYS) * DAY_US,
    sub: to.sub,
  };
  // Requested instants, before rounding: `micros` is the floor, so `to.micros < END_US` means the
  // instant itself is before 10000-01-01 whatever its digits past the sixth.
  if (from.micros < FIRST_US || to.micros >= END_US)
    invalid([{ field: 'from', code: 'OUT_OF_RANGE', message: 'Ngoài khoảng năm 0000–9999 (UTC)' }]);
  const digits = Math.max(from.sub.length, to.sub.length);
  const width = scaled(to, digits) - scaled(from, digits);
  if (width <= 0n)
    invalid([{ field: 'from', code: 'NOT_BEFORE_TO', message: 'Thời điểm bắt đầu phải trước to' }]);
  if (width > BigInt(MAX_WINDOW_DAYS) * DAY_US * 10n ** BigInt(digits))
    invalid([{ field: 'from', code: 'WINDOW_TOO_LONG', message: 'Tối đa 92 ngày' }]);
  const lo = ceilMicros(from);
  const hi = ceilMicros(to);
  return {
    from: lo,
    to: hi,
    last: hi - 1n,
    window: { from: formatInstant(from), to: formatInstant(to) },
  };
}
