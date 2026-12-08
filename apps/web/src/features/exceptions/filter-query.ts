import type { ExceptionWorkItem } from '@shipde/contracts';
import { CARRIERS, DUE_STATES, STATUSES, TYPES } from './labels';
import type { WorkboxFilters } from './exceptions-api';

/** `assigned_to` for cases nobody owns (D12). */
export const UNASSIGNED = 'UNASSIGNED';

const UUID_RE = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/**
 * Validates an optional UUID filter input (warehouse_id or custom assigned_to).
 * Blank means "no filter" (`null`); a valid UUID is normalized to lowercase (D12);
 * anything else returns `'INVALID'`.
 */
export function parseOptionalUuidFilter(raw: string): string | null | 'INVALID' {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!UUID_RE.test(trimmed)) return 'INVALID';
  return trimmed.toLowerCase();
}

/** The D12 range bounds the screen offers, each with the API's inclusive upper limit (D17). */
export const RANGE_LIMITS = {
  min_age_hours: 87600,
  max_age_hours: 87600,
  cod_min: Number.MAX_SAFE_INTEGER,
  cod_max: Number.MAX_SAFE_INTEGER,
  min_attempts: 1000,
  max_attempts: 1000,
} as const;
export type RangeKey = keyof typeof RANGE_LIMITS;
export const RANGE_KEYS = Object.keys(RANGE_LIMITS) as RangeKey[];
/** Min and max of each pair; an inverted pair is reported on its max field, as the API does. */
export const RANGE_PAIRS: readonly (readonly [RangeKey, RangeKey])[] = [
  ['min_age_hours', 'max_age_hours'],
  ['cod_min', 'cod_max'],
  ['min_attempts', 'max_attempts'],
];

export type RangeDraft = Record<RangeKey, string>;
export const EMPTY_DRAFT = Object.fromEntries(RANGE_KEYS.map((k) => [k, ''])) as RangeDraft;
export type Ranges = Partial<Record<RangeKey, number>>;

/**
 * D17: digits only (no sign, decimal point, exponent or grouping), at most the D12 bound; blank is
 * no bound. A rejected value or a min above its max is listed in `invalid` and nothing applies.
 */
export function parseRanges(draft: RangeDraft): { ranges: Ranges; invalid: RangeKey[] } {
  const ranges: Ranges = {};
  const invalid: RangeKey[] = [];
  for (const key of RANGE_KEYS) {
    const text = draft[key].trim();
    if (text === '') continue;
    // A digit string past 2^53 reads as at least 2^53, so it can never round into a bound.
    if (!/^\d+$/.test(text) || Number(text) > RANGE_LIMITS[key]) invalid.push(key);
    else ranges[key] = Number(text);
  }
  for (const [min, max] of RANGE_PAIRS) {
    const [low, high] = [ranges[min], ranges[max]];
    if (low !== undefined && high !== undefined && low > high) invalid.push(max);
  }
  return { ranges, invalid };
}

/** The applied range bounds as input text, so the inputs show what is in force. */
export function draftOf(filters: WorkboxFilters): RangeDraft {
  const draft = { ...EMPTY_DRAFT };
  for (const key of RANGE_KEYS) if (filters[key] !== undefined) draft[key] = String(filters[key]);
  return draft;
}

/** True when any filter beyond the API's defaults is in force. */
export function isFiltered(filters: WorkboxFilters): boolean {
  return (
    filters.type !== '' ||
    filters.status !== '' ||
    filters.carrier_code !== undefined ||
    filters.warehouse_id !== undefined ||
    filters.due_state !== undefined ||
    filters.assigned_to !== undefined ||
    RANGE_KEYS.some((key) => filters[key] !== undefined)
  );
}

/** D18: the list query, each applied filter once under its D12 name and only when set. */
export function workboxParams(filters: WorkboxFilters, page: number, pageSize: number) {
  const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (filters.type) query.set('type', filters.type);
  if (filters.status) query.set('status', filters.status);
  if (filters.carrier_code) query.set('carrier_code', filters.carrier_code);
  if (filters.warehouse_id) query.set('warehouse_id', filters.warehouse_id);
  if (filters.assigned_to) query.set('assigned_to', filters.assigned_to);
  if (filters.due_state) query.set('due_state', filters.due_state);
  for (const key of RANGE_KEYS) {
    const value = filters[key];
    if (value !== undefined) query.set(key, String(value));
  }
  return query;
}

const within = (value: number, low: number | undefined, high: number | undefined) =>
  (low === undefined || value >= low) && (high === undefined || value <= high);

/**
 * D19: a decoded row matches the applied B2 filters. Age is left to the server: its bounds are taken
 * at the database clock (D12). The owner compares case-insensitively, as the API reads a UUID.
 */
export function matchesFilters(item: ExceptionWorkItem, filters: WorkboxFilters): boolean {
  const owner = filters.assigned_to;
  return (
    (filters.carrier_code === undefined || item.carrier_code === filters.carrier_code) &&
    (filters.due_state === undefined || item.due_state === filters.due_state) &&
    (owner === undefined ||
      (owner === UNASSIGNED
        ? item.assigned_to === null
        : item.assigned_to?.toLowerCase() === owner.toLowerCase())) &&
    within(item.cod_amount, filters.cod_min, filters.cod_max) &&
    within(item.failed_attempts, filters.min_attempts, filters.max_attempts)
  );
}

export function readWorkboxFilters(params: URLSearchParams): WorkboxFilters {
  const pick = <T extends string>(key: string, allowed: readonly T[]) =>
    allowed.find((value) => value === params.get(key));
  const filters: WorkboxFilters = {
    type: pick('type', TYPES) ?? '',
    status: pick('status', STATUSES) ?? '',
  };
  const carrier = pick('carrier_code', CARRIERS);
  if (carrier) filters.carrier_code = carrier;
  const due = pick('due_state', DUE_STATES as ExceptionWorkItem['due_state'][]);
  if (due) filters.due_state = due;
  for (const key of ['warehouse_id', 'assigned_to'] as const) {
    const raw = params.get(key) ?? '';
    const value = parseOptionalUuidFilter(raw);
    if (value && value !== 'INVALID') filters[key] = value;
    if (key === 'assigned_to' && raw === UNASSIGNED) filters[key] = UNASSIGNED;
  }
  const draft = { ...EMPTY_DRAFT };
  for (const key of RANGE_KEYS) draft[key] = params.get(key) ?? '';
  const { ranges, invalid } = parseRanges(draft);
  return { ...filters, ...(invalid.length ? {} : ranges) };
}
