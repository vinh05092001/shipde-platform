/**
 * D10: the RFC 3339 §5.6 `date-time` grammar, exactly:
 *
 *   date-time      = full-date "T" full-time            ; "T" and "Z" case-insensitive (§5.6 NOTE)
 *   full-date      = date-fullyear "-" date-month "-" date-mday
 *   date-fullyear  = 4DIGIT                             ; 0000-9999, kept exact
 *   date-month     = 2DIGIT                             ; 01-12
 *   date-mday      = 2DIGIT                             ; 01-28/29/30/31 by month and leap year
 *   full-time      = partial-time time-offset
 *   partial-time   = time-hour ":" time-minute ":" time-second [time-secfrac]
 *   time-hour      = 2DIGIT                             ; 00-23
 *   time-minute    = 2DIGIT                             ; 00-59
 *   time-second    = 2DIGIT                             ; 00-59; 60 (leap second) refused, see below
 *   time-secfrac   = "." 1*DIGIT                        ; any length, truncated to milliseconds
 *   time-offset    = "Z" / time-numoffset
 *   time-numoffset = ("+" / "-") time-hour ":" time-minute
 *
 * DIGIT is ASCII 0-9 only (the regex has no `u` flag, so `\d` never matches other scripts). The
 * optional space separator the §5.6 NOTE permits is not accepted: GHN sends "T".
 *
 * Leap seconds (`:60`) are refused everywhere. RFC 3339 §5.7 lets an application restrict them;
 * checking one needs the IERS leap-second table, no UTC leap second has been inserted since
 * 2016-12-31, and GHN scans are post-2000 operational events, so a `:60` scan time is malformed
 * (also the historical 2016-12-31T23:59:60Z, by design).
 */
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

/**
 * UTC milliseconds for an exact calendar year. Date.UTC maps years 0-99 to 1900-1999, which would
 * move a year-0099 scan past the D7 year-2000 cutoff; setUTCFullYear keeps every year as given.
 */
function utcMs(year: number, month0: number, day: number, h = 0, m = 0, s = 0, ms = 0): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month0, day);
  return date.setUTCHours(h, m, s, ms);
}

const MINUTE_MS = 60_000;

/**
 * The UTC instant of an RFC 3339 §5.6 `date-time`, or null for anything outside the grammar or
 * its value ranges (Date.parse would turn Feb 30 into Mar 2). A leap second (`:60`) is null.
 */
export function rfc3339(value: string): Date | null {
  const m = DATE_TIME.exec(value);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > new Date(utcMs(year, month, 0)).getUTCDate()) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  let offset = 0;
  if (m[8] !== undefined) {
    const [oh, om] = [Number(m[9]), Number(m[10])];
    if (oh > 23 || om > 59) return null;
    offset = (m[8] === '-' ? -1 : 1) * (oh * 60 + om) * MINUTE_MS;
  }
  const millis = Number((m[7] ?? '').slice(0, 3).padEnd(3, '0'));
  return new Date(utcMs(year, month - 1, day, hour, minute, second, millis) - offset);
}
