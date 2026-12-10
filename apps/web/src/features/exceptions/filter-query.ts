import type { ExceptionWorkItem } from '@shipde/contracts';
import type { WorkboxFilters } from './exceptions-api';
import { CARRIERS, DUE_STATES, STATUS_GROUPS, STATUSES, TYPES, type StatusGroup } from './labels';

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

/** A waybill search the API accepts (D21): 3..64 of [A-Z0-9.-] once NFC, unspaced, upper case. */
const WAYBILL_PART = /^[A-Z0-9.-]{3,64}$/;

/**
 * D21 in the browser: blank is no search, a value the API accepts is sent normalised, a 1–2
 * character value is still being typed (`SHORT`) and anything else is refused (`INVALID`).
 */
export function parseWaybillSearch(raw: string): string | null | 'SHORT' | 'INVALID' {
  const code = raw.normalize('NFC').replace(/\s+/gu, '').toUpperCase();
  if (code === '') return null;
  if (/^[A-Z0-9.-]{1,2}$/.test(code)) return 'SHORT';
  return WAYBILL_PART.test(code) ? code : 'INVALID';
}

/** "Xóa lọc": every filter off; the tab stays (it is not a filter). */
export function clearFilters(filters: WorkboxFilters): WorkboxFilters {
  return filters.status_group
    ? { type: '', status: '', status_group: filters.status_group }
    : { type: '', status: '' };
}

/** True when any filter beyond the API's defaults is in force (a tab is not a filter). */
export function isFiltered(filters: WorkboxFilters): boolean {
  return (
    filters.q !== undefined ||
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
  if (filters.status_group) query.set('status_group', filters.status_group);
  if (filters.q) query.set('q', filters.q);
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

/** D22: the summary takes the list filters without paging or the state choice. */
export function summaryParams(filters: WorkboxFilters) {
  const query = workboxParams(filters, 1, 1);
  for (const key of ['page', 'page_size', 'status', 'status_group']) query.delete(key);
  return query;
}

const FILTER_KEYS = [
  'type',
  'status',
  'status_group',
  'q',
  'carrier_code',
  'warehouse_id',
  'assigned_to',
  'due_state',
  ...RANGE_KEYS,
] as const;
/** Inclusive pagination limit declared by listExceptionWorkbox. */
export const MAX_WORKBOX_PAGE = 100000;

const GROUP_KEYS = Object.keys(STATUS_GROUPS) as StatusGroup[];

function readOption<T extends string>(options: readonly T[], value: string | null): T | undefined {
  return options.find((option) => option === value);
}

/** Read only contract parameters. Invalid URL values never reach the list API. */
export function readWorkboxQuery(search: string): { filters: WorkboxFilters; page: number } {
  const params = new URLSearchParams(search);
  const one = (key: string) => {
    const values = params.getAll(key);
    return values.length === 1 ? values[0] : null;
  };
  const filters: WorkboxFilters = {
    type: readOption(TYPES, one('type')) ?? '',
    status: readOption(STATUSES, one('status')) ?? '',
  };
  const carrier = readOption(CARRIERS, one('carrier_code'));
  const dueState = readOption(DUE_STATES, one('due_state'));
  const warehouse = parseOptionalUuidFilter(one('warehouse_id') ?? '');
  const owner = one('assigned_to');
  const ownerId = owner === UNASSIGNED ? owner : parseOptionalUuidFilter(owner ?? '');
  // A tab group replaces the single state; with both in the address the old `status` wins (D20).
  const group = readOption(GROUP_KEYS, one('status_group'));
  if (group && group !== 'NEEDS_ACTION' && filters.status === '') filters.status_group = group;
  const typed = parseWaybillSearch(one('q') ?? '');
  if (typed && typed !== 'SHORT' && typed !== 'INVALID') filters.q = typed;
  if (carrier) filters.carrier_code = carrier;
  if (dueState) filters.due_state = dueState;
  if (warehouse && warehouse !== 'INVALID') filters.warehouse_id = warehouse;
  if (ownerId && ownerId !== 'INVALID') filters.assigned_to = ownerId;

  const draft = { ...EMPTY_DRAFT };
  for (const key of RANGE_KEYS) draft[key] = one(key) ?? '';
  const { ranges, invalid } = parseRanges(draft);
  for (const key of invalid) delete ranges[key];

  const rawPage = one('page') ?? '';
  const page = Number(rawPage);
  return {
    filters: { ...filters, ...ranges },
    page: /^[1-9]\d*$/.test(rawPage) && page <= MAX_WORKBOX_PAGE ? page : 1,
  };
}

/** Applied URL state leaves unrelated parameters and the hash available to the caller. */
export function writeWorkboxSearch(search: string, filters: WorkboxFilters, page: number): string {
  const params = new URLSearchParams(search);
  const query = workboxParams(filters, page, 1);
  for (const key of FILTER_KEYS) {
    const value = query.get(key);
    if (value === null) params.delete(key);
    else params.set(key, value);
  }
  if (page === 1) params.delete('page');
  else params.set('page', String(page));
  return params.size > 0 ? `?${params}` : '';
}

const within = (value: number, low: number | undefined, high: number | undefined) =>
  (low === undefined || value >= low) && (high === undefined || value <= high);

/**
 * D19: a decoded row matches the applied B2 filters. Age is left to the server: its bounds are taken
 * at the database clock (D12). The owner compares case-insensitively, as the API reads a UUID.
 */
export function matchesFilters(item: ExceptionWorkItem, filters: WorkboxFilters): boolean {
  const owner = filters.assigned_to;
  const code = item.tracking_code.normalize('NFC').toUpperCase();
  return (
    (filters.q === undefined || code.includes(filters.q)) &&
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
