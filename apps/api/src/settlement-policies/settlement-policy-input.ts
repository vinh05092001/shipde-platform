import { CanonicalApiException } from '../auth/auth.service';

const FIELDS = new Set([
  'carrier_account_id',
  'eligibility_days_after_delivery',
  'batch_weekdays',
  'batch_cutoff_time',
  'transfer_lag_business_days',
  'holidays',
  'source_reference',
  'effective_from',
  'effective_to',
]);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const MAX_HOLIDAYS = 60;
export const MAX_SOURCE_CODE_POINTS = 512;

// Field names only: submitted values never enter an error body. An unknown key is reported as
// `body`, since a property name can itself carry PII (an e-mail address as a key).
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

/**
 * Strict create body: closed key set, bounded ranges and a required source (D3-D5). Every key is
 * checked against the allowlist, including an empty one, and only own properties are read.
 */
export function policyInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const raw = body as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!FIELDS.has(key)) invalid('body', 'UNKNOWN_FIELD');
  }
  const b = (key: string) => (Object.hasOwn(raw, key) ? raw[key] : undefined);
  const account = b('carrier_account_id');
  if (typeof account !== 'string' || !UUID.test(account)) invalid('carrier_account_id');
  const cutoff = b('batch_cutoff_time');
  if (typeof cutoff !== 'string' || !TIME.test(cutoff)) invalid('batch_cutoff_time');
  const rawSource = b('source_reference');
  // Length and characters are checked on the submitted value, in code points as the contract and
  // the VARCHAR column count them; trimming only follows a value the contract already accepts.
  if (
    typeof rawSource !== 'string' ||
    [...rawSource].length > MAX_SOURCE_CODE_POINTS ||
    /\p{Cc}/u.test(rawSource)
  )
    invalid('source_reference');
  const source = rawSource.trim();
  if (!source) invalid('source_reference');
  const from = date(b('effective_from'), 'effective_from');
  const rawTo = b('effective_to');
  const to = rawTo == null ? null : date(rawTo, 'effective_to');
  if (to && to < from) invalid('effective_to', 'BEFORE_EFFECTIVE_FROM');
  return {
    carrier_account_id: account.toLowerCase(),
    eligibility_days_after_delivery: int(
      b('eligibility_days_after_delivery'),
      0,
      90,
      'eligibility_days_after_delivery'
    ),
    batch_weekdays: weekdays(b('batch_weekdays')),
    batch_cutoff_time: cutoff,
    transfer_lag_business_days: int(
      b('transfer_lag_business_days'),
      0,
      30,
      'transfer_lag_business_days'
    ),
    holidays: holidays(b('holidays')),
    source_reference: source,
    effective_from: from,
    effective_to: to,
  };
}

/** Also declared inline on listSettlementPolicies so the contract and runtime agree. */
export const MAX_PAGE = 100000;

function positive(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

/** Optional account filter plus the shared page/page_size convention (default 50, max 200). */
export function listInput(query: Record<string, unknown>) {
  const read = (key: string) => (Object.hasOwn(query, key) ? query[key] : undefined);
  const account = read('carrier_account_id');
  if (account !== undefined && (typeof account !== 'string' || !UUID.test(account)))
    invalid('carrier_account_id');
  return {
    carrier_account_id: account === undefined ? undefined : account.toLowerCase(),
    page: positive(read('page'), 1, MAX_PAGE, 'page'),
    page_size: positive(read('page_size'), 50, 200, 'page_size'),
  };
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

export type PolicyInput = ReturnType<typeof policyInput>;
export type ListInput = ReturnType<typeof listInput>;
