// Strict RFC 3339 date-times for every timestamp in the draft feature: a real calendar date,
// year 0000-9999, second < 60 and an offset of at most 23:59. Date.parse alone accepts 30 February
// and offsets such as +99:00, which later make Intl throw RangeError.
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;

const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Milliseconds since the epoch, or null when the text is not a strict RFC 3339 date-time. */
export function parseDateTime(v: unknown): number | null {
  const m = typeof v === 'string' ? RFC3339.exec(v) : null;
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (month < 1 || month > 12 || day < 1) return null;
  if (day > (month === 2 && leap(year) ? 29 : DAYS[month - 1])) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const offsetHour = m[8] ? Number(m[9]) : 0;
  const offsetMinute = m[8] ? Number(m[10]) : 0;
  if (offsetHour > 23 || offsetMinute > 59) return null;
  const at = new Date(0);
  // setUTCFullYear keeps years 0-99 as written (Date.UTC would map them to 1900-1999).
  at.setUTCFullYear(year, month - 1, day);
  at.setUTCHours(hour, minute, second, Number((m[7] ?? '0').padEnd(3, '0').slice(0, 3)));
  const sign = m[8] === '-' ? -1 : 1;
  const ms = at.getTime() - sign * (offsetHour * 60 + offsetMinute) * 60_000;
  return Number.isFinite(ms) ? ms : null;
}

export const isDateTime = (v: unknown): v is string => parseDateTime(v) !== null;

const when = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Display text for a timestamp; never throws, and anything off-contract reads as unavailable. */
export function formatDateTime(v: unknown): string | null {
  const ms = parseDateTime(v);
  if (ms === null) return null;
  try {
    return when.format(new Date(ms));
  } catch {
    return null;
  }
}
