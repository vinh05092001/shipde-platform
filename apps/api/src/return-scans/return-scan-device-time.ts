/**
 * FEAT-RET-02 D9: the time a device read the label, as RFC 3339 with an explicit offset. Groups:
 * year, month, day, hour, minute, second, fraction, offset.
 */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
/** A device clock may run at most this far ahead of the server. */
export const DEVICE_TIME_MAX_AHEAD_MS = 5 * 60 * 1000;
/** An offline queue older than this is not trusted. */
export const DEVICE_TIME_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function offsetMinutes(offset: string): number | null {
  if (offset === 'Z') return 0;
  const hours = Number(offset.slice(1, 3));
  const minutes = Number(offset.slice(4, 6));
  if (hours > 23 || minutes > 59) return null;
  return (offset[0] === '-' ? -1 : 1) * (hours * 60 + minutes);
}

/**
 * The instant the value names, or null when it is not an RFC 3339 date-time with an offset or names
 * no real calendar time (February 30th, hour 24, a leap second). Sub-millisecond digits are dropped.
 */
export function parseDeviceTime(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const m = RFC3339.exec(value);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const offset = offsetMinutes(m[8]);
  if (offset === null || hour > 23 || minute > 59 || second > 59) return null;
  const millis = Number((m[7] ?? '').padEnd(3, '0').slice(0, 3));
  const local = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis));
  // Date.UTC rolls an impossible day over into the next month; a real date survives unchanged.
  if (
    local.getUTCFullYear() !== year ||
    local.getUTCMonth() !== month - 1 ||
    local.getUTCDate() !== day
  )
    return null;
  return new Date(local.getTime() - offset * 60 * 1000);
}

/** D9: a device time is accepted only within 30 days before and 5 minutes after the server time. */
export function deviceTimeInWindow(instant: Date, now: Date): boolean {
  const delta = instant.getTime() - now.getTime();
  return delta <= DEVICE_TIME_MAX_AHEAD_MS && delta >= -DEVICE_TIME_MAX_AGE_MS;
}
