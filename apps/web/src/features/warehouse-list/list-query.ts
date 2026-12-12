import type { Warehouse } from '@shipde/contracts';

/**
 * FEAT-COM-02 B1. The warehouses screen asks `GET /api/v1/warehouses` for one page at a time
 * (A1 policy: page from 1, limit 1..100, sort over name/code/created_at, status filter).
 */
export type WarehouseStatusFilter = 'ALL' | 'active' | 'inactive';
export type WarehouseSort = '' | 'name' | '-name' | 'code' | '-code' | 'created_at' | '-created_at';

export interface WarehouseListQuery {
  page: number;
  limit: number;
  sort: WarehouseSort;
  status: WarehouseStatusFilter;
}

export const PAGE_SIZES = [10, 20, 50] as const;
export const DEFAULT_QUERY: WarehouseListQuery = { page: 1, limit: 20, sort: '', status: 'ALL' };

/** '' keeps the server's own order: default warehouse first, then oldest. */
export const SORT_OPTIONS: { value: WarehouseSort; label: string }[] = [
  { value: '', label: 'Mặc định (kho mặc định trước)' },
  { value: 'name', label: 'Tên kho A → Z' },
  { value: '-name', label: 'Tên kho Z → A' },
  { value: 'code', label: 'Mã kho A → Z' },
  { value: '-code', label: 'Mã kho Z → A' },
  { value: '-created_at', label: 'Mới tạo trước' },
  { value: 'created_at', label: 'Cũ nhất trước' },
];

const STATUSES: readonly WarehouseStatusFilter[] = ['ALL', 'active', 'inactive'];
const SORTS: readonly string[] = SORT_OPTIONS.map((option) => option.value);
const wholeNumber = (value: string | null, max: number): number | null =>
  value !== null && /^[1-9]\d{0,4}$/.test(value) && Number(value) <= max ? Number(value) : null;

/**
 * Reads the list view from the page address. Every parameter is checked against the values the
 * API accepts (A1 policy: limit 1..100, page up to MAX_PAGE); anything else falls back to default.
 */
export function readWarehouseQuery(search: string): WarehouseListQuery {
  const params = new URLSearchParams(search);
  const sort = params.get('sort') ?? '';
  const status = params.get('status') ?? '';
  return {
    page: wholeNumber(params.get('page'), MAX_PAGE) ?? DEFAULT_QUERY.page,
    limit: wholeNumber(params.get('limit'), 100) ?? DEFAULT_QUERY.limit,
    sort: SORTS.includes(sort) ? (sort as WarehouseSort) : DEFAULT_QUERY.sort,
    status: STATUSES.includes(status as WarehouseStatusFilter)
      ? (status as WarehouseStatusFilter)
      : DEFAULT_QUERY.status,
  };
}

/** Writes the list view into the address: defaults are omitted, unrelated parameters are kept. */
export function warehouseQueryParams(query: WarehouseListQuery, search = ''): URLSearchParams {
  const params = new URLSearchParams(search);
  const entries: [string, string, boolean][] = [
    ['status', query.status, query.status !== DEFAULT_QUERY.status],
    ['sort', query.sort, query.sort !== DEFAULT_QUERY.sort],
    ['limit', String(query.limit), query.limit !== DEFAULT_QUERY.limit],
    ['page', String(query.page), query.page !== DEFAULT_QUERY.page],
  ];
  for (const [key, value, set] of entries) {
    if (set) params.set(key, value);
    else params.delete(key);
  }
  return params;
}

/** True when any filter, sort or page size differs from the default view. */
export const hasListFilters = (query: WarehouseListQuery): boolean =>
  query.status !== DEFAULT_QUERY.status ||
  query.sort !== DEFAULT_QUERY.sort ||
  query.limit !== DEFAULT_QUERY.limit;

/** Paging is always explicit, so the server never falls back to returning every row. */
export function warehouseListPath(query: WarehouseListQuery): string {
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
  if (query.sort) params.set('sort', query.sort);
  if (query.status !== 'ALL') params.set('status', query.status);
  return `/api/v1/warehouses?${params.toString()}`;
}

export interface WarehousePage {
  rows: Warehouse[];
  total: number;
  page: number;
  limit: number;
}

/** The API refuses any page above this (apps/api/src/lists/list-query.ts MAX_LIST_PAGE). */
export const MAX_PAGE = 10000;

const count = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min;
/** A JSON object: never null and never an array (the contract types these fields `object`). */
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const isOptionalText = (value: unknown) => value === undefined || value === null || isText(value);
const isOptionalObject = (value: unknown) =>
  value === undefined || value === null || isObject(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown) => isText(value) && UUID.test(value);
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/;
/** Strict RFC 3339: a real calendar day (leap years included), never one Date.parse rolls over. */
function isDateTime(value: unknown): boolean {
  const match = isText(value) ? DATE_TIME.exec(value) : null;
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  const offsetOk = match[8] === 'Z' || (Number(match[9]) < 24 && Number(match[10]) < 60);
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    offsetOk
  );
}

const TEXT = [
  'name',
  'code',
  'contact_name',
  'contact_phone',
  'address_line',
  'district',
  'city',
] as const;
const OPTIONAL_TEXT = [
  'contact_email',
  'ward',
  'postal_code',
  'return_contact_name',
  'return_contact_phone',
  'return_address_line',
  'return_ward',
  'return_district',
  'return_city',
  'cutoff_time',
  'schedule_notes',
  'printer_name',
] as const;
const FLAGS = ['is_default', 'use_different_return_address', 'printer_auto_print'] as const;
const OPTIONAL_OBJECTS = [
  'return_address_json',
  'operating_hours',
  'contacts_json',
  'printer_config',
] as const;

function hasValidPin(row: Record<string, unknown>): boolean {
  const { latitude, longitude, location_source, location_pinned_at } = row;
  // Tolerate a pre-feature API during rollout, but reject partial or unsafe coordinate data.
  if (latitude == null && longitude == null)
    return location_source == null && location_pinned_at == null;
  return (
    typeof latitude === 'number' &&
    latitude >= 8 &&
    latitude <= 24 &&
    typeof longitude === 'number' &&
    longitude >= 102 &&
    longitude <= 118 &&
    location_source === 'OWNER_PIN' &&
    isDateTime(location_pinned_at)
  );
}

/** A row is a warehouse only when every field the screen reads has its contract type. */
function isWarehouse(row: unknown): row is Warehouse {
  if (!isObject(row)) return false;
  if (!isUuid(row.id) || !isUuid(row.merchant_id)) return false;
  if (row.status !== 'active' && row.status !== 'inactive') return false;
  if (!['A6', 'A5', 'A4', 'K80'].includes(row.printer_paper_size as string)) return false;
  if (row.printer_dpi !== 203 && row.printer_dpi !== 300) return false;
  if (!isObject(row.address_json) || !hasValidPin(row)) return false;
  if (!isDateTime(row.created_at) || !isDateTime(row.updated_at)) return false;
  return (
    TEXT.every((key) => isText(row[key])) &&
    OPTIONAL_TEXT.every((key) => isOptionalText(row[key])) &&
    FLAGS.every((key) => typeof row[key] === 'boolean') &&
    OPTIONAL_OBJECTS.every((key) => isOptionalObject(row[key]))
  );
}

/** How many rows page `page` of `total` holds at `limit`: 0 past the last page. */
const rowsOnPage = (total: number, page: number, limit: number): number =>
  Math.max(0, Math.min(limit, total - (page - 1) * limit));

/**
 * Accepts only a page that answers the query that was sent: `success` is true, the correlation id
 * is present, every row is a warehouse with UUID ids, page and
 * limit echo the request, and the row count is exactly what the total puts on that page (so an
 * empty page is either an empty list or a page past the end). Anything else is a broken answer
 * and is shown as an error, never as data.
 */
export function readWarehousePage(body: unknown, sent: WarehouseListQuery): WarehousePage | null {
  if (!isObject(body) || body.success !== true) return null;
  const { data, meta } = body;
  if (!Array.isArray(data) || !isObject(meta)) return null;
  if (!isText(meta.correlation_id) || meta.correlation_id === '') return null;
  const { total, page, limit } = meta;
  if (!count(total, 0) || page !== sent.page || limit !== sent.limit) return null;
  if (data.length !== rowsOnPage(total, sent.page, sent.limit)) return null;
  if (!data.every(isWarehouse)) return null;
  return { rows: data, total, page: sent.page, limit: sent.limit };
}

/** Pages the API will serve: at least 1, never above MAX_PAGE. */
export const pageCount = (total: number, limit: number): number =>
  Math.min(MAX_PAGE, Math.max(1, Math.ceil(total / limit)));
