import { CanonicalApiException } from '../auth/auth.service';

const DAY_MS = 24 * 60 * 60 * 1000;
/** D5: the default window is the last 30 days; no window may exceed 92 days. */
export const DEFAULT_WINDOW_DAYS = 30;
export const MAX_WINDOW_DAYS = 92;
const KEYS = new Set(['from', 'to']);

/** RFC 3339 date-time with an explicit offset; fractional seconds up to nanoseconds. */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/;

type Field = { field: string; code: string; message: string };
export type WindowQuery = { from?: Date; to?: Date };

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

/** A real calendar date and clock time (no Feb 30, no second 60), else null. */
export function parseRfc3339(text: string): Date | null {
  const m = RFC3339.exec(text);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  const realDate =
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day;
  const offsetOk = m[8] === 'Z' || (Number(m[9]) < 24 && Number(m[10]) < 60);
  if (!realDate || hour > 23 || minute > 59 || second > 59 || !offsetOk) return null;
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? null : at;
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
    const parsed = parseRfc3339(value);
    if (!parsed)
      fields.push({ field: key, code: 'INVALID_DATE_TIME', message: 'Cần thời điểm RFC 3339' });
    else out[key as 'from' | 'to'] = parsed;
  }
  if (fields.length) invalid(fields);
  return out;
}

/** Fills the defaults from the database clock and checks order and width (D5). */
export function resolveWindow(query: WindowQuery, now: Date) {
  const to = query.to ?? now;
  const from = query.from ?? new Date(to.getTime() - DEFAULT_WINDOW_DAYS * DAY_MS);
  if (from.getTime() >= to.getTime())
    invalid([{ field: 'from', code: 'NOT_BEFORE_TO', message: 'Thời điểm bắt đầu phải trước to' }]);
  if (to.getTime() - from.getTime() > MAX_WINDOW_DAYS * DAY_MS)
    invalid([{ field: 'from', code: 'WINDOW_TOO_LONG', message: 'Tối đa 92 ngày' }]);
  return { from, to };
}
