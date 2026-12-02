import { CanonicalApiException } from '../auth/auth.service';

const FIELDS = [
  'carrier_account_id',
  'eligibility_days_after_delivery',
  'batch_weekdays',
  'batch_cutoff_time',
  'transfer_lag_business_days',
  'holidays',
  'source_reference',
  'effective_from',
  'effective_to',
];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const MAX_HOLIDAYS = 60;

// Field names only: submitted values never enter an error body.
export function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Chính sách đối soát không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function int(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    invalid(field);
  return value;
}

/** Calendar date at UTC midnight; rejects impossible dates such as 2026-02-30. */
function date(value: unknown, field: string): Date {
  const d = typeof value === 'string' && DATE.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) invalid(field);
  return d;
}

/** Sorted, duplicate-free list; a duplicate is reported rather than silently merged. */
function uniqueSorted<T extends number | Date>(items: T[], field: string): T[] {
  const keys = items.map(Number);
  if (new Set(keys).size !== keys.length) invalid(field, 'DUPLICATE');
  return [...items].sort((a, b) => Number(a) - Number(b));
}

function weekdays(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 7) invalid('batch_weekdays');
  return uniqueSorted(
    value.map((v) => int(v, 1, 7, 'batch_weekdays')),
    'batch_weekdays'
  );
}

function holidays(value: unknown): Date[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_HOLIDAYS) invalid('holidays');
  return uniqueSorted(
    value.map((v) => date(v, 'holidays')),
    'holidays'
  );
}

/** Strict create body: closed key set, bounded ranges and a required source (D3-D5). */
export function policyInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const b = body as Record<string, unknown>;
  const unknownKey = Object.keys(b).find((key) => !FIELDS.includes(key));
  if (unknownKey) invalid(unknownKey, 'UNKNOWN_FIELD');
  const account = b.carrier_account_id;
  if (typeof account !== 'string' || !UUID.test(account)) invalid('carrier_account_id');
  const cutoff = b.batch_cutoff_time;
  if (typeof cutoff !== 'string' || !TIME.test(cutoff)) invalid('batch_cutoff_time');
  const source = typeof b.source_reference === 'string' ? b.source_reference.trim() : '';
  if (!source || source.length > 512 || /\p{Cc}/u.test(source)) invalid('source_reference');
  const from = date(b.effective_from, 'effective_from');
  const to = b.effective_to == null ? null : date(b.effective_to, 'effective_to');
  if (to && to < from) invalid('effective_to', 'BEFORE_EFFECTIVE_FROM');
  return {
    carrier_account_id: account.toLowerCase(),
    eligibility_days_after_delivery: int(
      b.eligibility_days_after_delivery,
      0,
      90,
      'eligibility_days_after_delivery'
    ),
    batch_weekdays: weekdays(b.batch_weekdays),
    batch_cutoff_time: cutoff,
    transfer_lag_business_days: int(
      b.transfer_lag_business_days,
      0,
      30,
      'transfer_lag_business_days'
    ),
    holidays: holidays(b.holidays),
    source_reference: source,
    effective_from: from,
    effective_to: to,
  };
}

function positive(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

/** Optional account filter plus the shared page/page_size convention (default 50, max 200). */
export function listInput(query: Record<string, unknown>) {
  const account = query.carrier_account_id;
  if (account !== undefined && (typeof account !== 'string' || !UUID.test(account)))
    invalid('carrier_account_id');
  return {
    carrier_account_id: account === undefined ? undefined : account.toLowerCase(),
    page: positive(query.page, 1, 100000, 'page'),
    page_size: positive(query.page_size, 50, 200, 'page_size'),
  };
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

export type PolicyInput = ReturnType<typeof policyInput>;
export type ListInput = ReturnType<typeof listInput>;
