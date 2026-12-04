/**
 * The one RFC 3339 date-time parser and renderer of the tracking feature (FEAT-TRK-04 D11.4, review
 * round 4; a slice-local copy of the exceptions feature's parser). Pure integer arithmetic, no Date
 * or Intl: `Date.UTC` maps years 0000-0099 to 19xx, and Intl shows two-digit or era years and the
 * zone's pre-1906 local mean time, so neither can judge or show every contract-valid value.
 *
 * Accepted: `YYYY-MM-DDTHH:MM:SS[.fraction](Z|±HH:MM)`, year 0000-9999, a real calendar day
 * (Gregorian leap years), hour 00-23, minute 00-59, second 00-59 (no leap second, D11.4), offset
 * hours 00-23 and minutes 00-59; `T` and `Z` in either case.
 */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

const MINUTE = 60;
const DAY = 86_400;
/** Vietnam time: the screen shows UTC+07:00 (fixed since 1975), whatever the browser's zone. */
const VIETNAM_OFFSET = 7 * 60 * MINUTE;

/**
 * An exact instant: whole seconds since 1970-01-01T00:00:00Z (a safe integer for years 0000-9999)
 * plus the fraction's decimal digits as written. Nothing is rounded, so two instants compare
 * exactly whatever the number of fraction digits.
 */
export interface Instant {
  seconds: number;
  fraction: string;
}

export const isLeapYear = (y: number) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** Days from 1970-01-01 to a proleptic Gregorian date (H. Hinnant's days_from_civil). */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

/** The inverse of daysFromCivil. */
function civilFromDays(days: number): [number, number, number] {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (month <= 2 ? 1 : 0), month, day];
}

/** The exact instant `v` names, or null when `v` is not a valid date-time. */
export function parseTimestamp(v: unknown): Instant | null {
  const m = typeof v === 'string' ? RFC3339.exec(v) : null;
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  let offset = 0;
  if (m[8]) {
    const [offH, offM] = [Number(m[9]), Number(m[10])];
    if (offH > 23 || offM > 59) return null;
    offset = (m[8] === '-' ? -1 : 1) * (offH * 60 + offM) * MINUTE;
  }
  const local = daysFromCivil(year, month, day) * DAY + (hour * 60 + minute) * 60 + second;
  return { seconds: local - offset, fraction: m[7] ?? '' };
}

/**
 * Whole minutes from `from` to `to`: the floor of the exact difference. The fractions only decide
 * whether one second is borrowed (`to`'s fraction below `from`'s); equal-length digit strings
 * compare like the numbers they spell. Negative when `to` is earlier.
 */
export function wholeMinutesBetween(from: Instant, to: Instant): number {
  const width = Math.max(from.fraction.length, to.fraction.length);
  const borrow = to.fraction.padEnd(width, '0') < from.fraction.padEnd(width, '0') ? 1 : 0;
  return Math.floor((to.seconds - from.seconds - borrow) / MINUTE);
}

export const isTimestamp = (v: unknown): v is string => parseTimestamp(v) !== null;

const pad = (n: number, width = 2) => (n < 0 ? '-' : '') + String(Math.abs(n)).padStart(width, '0');

/** `HH:mm dd/MM/yyyy` in Vietnam time; '—' for anything that is not a valid date-time. */
export function formatVietnamTime(iso: unknown): string {
  const at = parseTimestamp(iso);
  if (at === null) return '—';
  const shifted = at.seconds + VIETNAM_OFFSET;
  const days = Math.floor(shifted / DAY);
  const minutes = Math.floor((shifted - days * DAY) / MINUTE);
  const [year, month, day] = civilFromDays(days);
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)} ${pad(day)}/${pad(month)}/${pad(year, 4)}`;
}
