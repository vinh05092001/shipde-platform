import { CanonicalApiException } from '../auth/auth.service';

const FIELDS = new Set(['carrier_account_id', 'period_start', 'period_end']);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
/** D4: an inclusive period of at most 366 days (a leap year), mirrored by the CHECK constraint. */
export const MAX_PERIOD_DAYS = 366;

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Kỳ đối soát không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function uuid(value: unknown, field: string): string {
  if (!isUuid(value)) invalid(field);
  return value.toLowerCase();
}

/** Calendar date at UTC midnight; rejects impossible dates such as 2026-02-30 by a round trip. */
function date(value: unknown, field: string): Date {
  const d = typeof value === 'string' && DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) invalid(field);
  return d;
}

/** Strict create body: closed key set, a shop carrier account and an inclusive date range. */
export function periodInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const b = body as Record<string, unknown>;
  const unknownKey = Object.keys(b).find((key) => !FIELDS.has(key));
  // `!== undefined`: an empty property name ("") is falsy but still an unknown key.
  if (unknownKey !== undefined) invalid(unknownKey, 'UNKNOWN_FIELD');
  const carrier_account_id = uuid(b.carrier_account_id, 'carrier_account_id');
  const period_start = date(b.period_start, 'period_start');
  const period_end = date(b.period_end, 'period_end');
  if (period_end < period_start) invalid('period_end', 'BEFORE_PERIOD_START');
  if ((period_end.getTime() - period_start.getTime()) / DAY_MS >= MAX_PERIOD_DAYS)
    invalid('period_end', 'PERIOD_TOO_LONG');
  return { carrier_account_id, period_start, period_end };
}

function positive(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

/** Optional account filter plus the shared page/page_size convention (default 50, max 200). */
export function listInput(query: Record<string, unknown>) {
  return {
    carrier_account_id:
      query.carrier_account_id === undefined
        ? undefined
        : uuid(query.carrier_account_id, 'carrier_account_id'),
    page: positive(query.page, 1, 100000, 'page'),
    page_size: positive(query.page_size, 50, 200, 'page_size'),
  };
}

export type PeriodInput = ReturnType<typeof periodInput>;
export type ListInput = ReturnType<typeof listInput>;
