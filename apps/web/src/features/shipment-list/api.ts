import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ShipmentListItem } from '@shipde/contracts';
import { CARRIER_LABEL, STATUS_LABEL } from '@/features/tracking/labels';
import { parseTimestamp } from '@/features/tracking/timestamp';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** FEAT-SHP-08 D2: rows per page (the API default; maximum 100). */
export const SHIPMENT_PAGE_SIZE = 20;

export type ShipmentStatus = ShipmentListItem['status'];
export type ShipmentCarrier = ShipmentListItem['carrier_code'];

export const STATUSES = Object.keys(STATUS_LABEL) as ShipmentStatus[];
export const CARRIERS = Object.keys(CARRIER_LABEL) as ShipmentCarrier[];

/** Applied filters; null means "any". Names and shapes mirror the A1 query validation (D3). */
export interface ShipmentFilters {
  status: ShipmentStatus | null;
  carrier: ShipmentCarrier | null;
  createdFrom: string | null;
  createdTo: string | null;
  warehouseId: string | null;
  q: string | null;
}

export const NO_FILTERS: ShipmentFilters = {
  status: null,
  carrier: null,
  createdFrom: null,
  createdTo: null,
  warehouseId: null,
  q: null,
};

export type ShipmentListFailureKind =
  | 'session'
  | 'forbidden'
  /** 400 INVALID_CURSOR on a continuation: the list restarts at the first page. */
  | 'invalid_page'
  | 'invalid_filter'
  /** No usable answer: network, 5xx, unexpected status or an off-contract body. */
  | 'unavailable';

export class ShipmentListError extends Error {
  constructor(
    readonly kind: ShipmentListFailureKind,
    readonly correlationId: string | null = null
  ) {
    super(kind);
    this.name = 'ShipmentListError';
  }
}

export interface ShipmentPage {
  items: ShipmentListItem[];
  nextCursor: string | null;
  correlationId: string;
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Closed schemas (additionalProperties: false): exactly these keys, nothing more. */
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** LIKE wildcards and its escape character: the API matches a search literally or refuses it. */
const LIKE_SPECIAL = /[%_\\]/;
const ITEM_KEYS = [
  'id',
  'tracking_code',
  'carrier_code',
  'status',
  'order_code',
  'recipient_name',
  'cod_amount',
  'warehouse_id',
  'created_at',
] as const;

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

/** A real calendar day `YYYY-MM-DD` from year 1000 on (30 February is refused). */
export function isDay(value: string): boolean {
  const m = DAY.exec(value);
  if (!m) return false;
  const [year, month, day] = m.slice(1).map(Number);
  // Years before 1000 are keyboard entry in progress (Chromium fills 0002 after one digit).
  if (year < 1000 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

/** The search as the API reads it: trimmed and NFC, so the 3-64 length is counted the same way. */
const searchText = (value: string) => value.trim().normalize('NFC');

/**
 * Client mirror of the A1 rules (D3), so a refused filter never leaves the browser. Keys are the
 * filter fields; values are the Vietnamese messages shown under each input.
 */
export function filterErrors(
  filters: ShipmentFilters
): Partial<Record<keyof ShipmentFilters, string>> {
  const errors: Partial<Record<keyof ShipmentFilters, string>> = {};
  if (filters.status !== null && !STATUSES.includes(filters.status))
    errors.status = 'Trạng thái không hợp lệ.';
  if (filters.carrier !== null && !CARRIERS.includes(filters.carrier))
    errors.carrier = 'Hãng vận chuyển không hợp lệ.';
  if (filters.warehouseId !== null && !isUuid(filters.warehouseId))
    errors.warehouseId = 'Kho không hợp lệ.';
  if (filters.q !== null) {
    const q = searchText(filters.q);
    const length = [...q].length;
    if (length < 3 || length > 64) errors.q = 'Nhập từ 3 đến 64 ký tự.';
    else if (LIKE_SPECIAL.test(q)) errors.q = 'Không dùng ký tự %, _ hoặc \\.';
  }
  const from = filters.createdFrom;
  const to = filters.createdTo;
  if (from !== null && !isDay(from)) errors.createdFrom = 'Chọn ngày hợp lệ.';
  if (to !== null && !isDay(to)) errors.createdTo = 'Chọn ngày hợp lệ.';
  if (from !== null && to !== null && isDay(from) && isDay(to) && from > to)
    errors.createdTo = 'Ngày kết thúc phải từ ngày bắt đầu trở đi.';
  return errors;
}

export const hasFilters = (filters: ShipmentFilters) =>
  Object.values(filters).some((value) => value !== null);

/** Address parameter of each filter: the API's own names, so a shared link reads plainly. */
const PARAM: Record<keyof ShipmentFilters, string> = {
  status: 'status',
  carrier: 'carrier_code',
  createdFrom: 'created_from',
  createdTo: 'created_to',
  warehouseId: 'warehouse_id',
  q: 'q',
};
const FIELDS = Object.keys(PARAM) as (keyof ShipmentFilters)[];

/**
 * Filters restored from the page address. A missing or malformed value means no filter for that
 * field; a date range in the wrong order drops the end day. Unrelated parameters are ignored.
 */
export function readShipmentFilters(search: string): ShipmentFilters {
  const params = new URLSearchParams(search);
  const filters = { ...NO_FILTERS };
  for (const field of FIELDS) {
    const raw = params.get(PARAM[field]);
    if (raw === null || raw.trim() === '') continue;
    const value = field === 'q' ? searchText(raw) : raw.trim();
    const single = { ...NO_FILTERS, [field]: value } as ShipmentFilters;
    if (!filterErrors(single)[field])
      (filters as Record<keyof ShipmentFilters, string | null>)[field] =
        field === 'warehouseId' ? value.toLowerCase() : value;
  }
  if (filterErrors(filters).createdTo) filters.createdTo = null;
  return filters;
}

/** The page address for `filters`, keeping every unrelated parameter of `search`. */
export function shipmentFilterParams(filters: ShipmentFilters, search = ''): URLSearchParams {
  const params = new URLSearchParams(search);
  for (const field of FIELDS) {
    const value = filters[field];
    if (value !== null) params.set(PARAM[field], value);
    else params.delete(PARAM[field]);
  }
  return params;
}

/** The GET /api/v1/shipments query for one page: explicit limit, applied filters and the cursor. */
export function shipmentQuery(filters: ShipmentFilters, cursor: string | null): URLSearchParams {
  const params = new URLSearchParams({ limit: String(SHIPMENT_PAGE_SIZE) });
  for (const field of FIELDS) {
    const value = filters[field];
    if (value !== null) params.set(PARAM[field], value);
  }
  if (cursor) params.set('cursor', cursor);
  return params;
}

function isItem(v: unknown): v is ShipmentListItem {
  return (
    hasExactly(v, ITEM_KEYS) &&
    isUuid(v.id) &&
    isText(v.tracking_code, 128) &&
    typeof v.carrier_code === 'string' &&
    Object.hasOwn(CARRIER_LABEL, v.carrier_code) &&
    typeof v.status === 'string' &&
    Object.hasOwn(STATUS_LABEL, v.status) &&
    typeof v.order_code === 'string' &&
    v.order_code.length <= 256 &&
    typeof v.recipient_name === 'string' &&
    v.recipient_name.length <= 512 &&
    Number.isSafeInteger(v.cod_amount) &&
    (v.cod_amount as number) >= 0 &&
    (v.warehouse_id === null || isUuid(v.warehouse_id)) &&
    parseTimestamp(v.created_at) !== null
  );
}

/**
 * Decodes a 200 against the closed ShipmentListResponse. Anything off the contract (an extra key,
 * a wrong type, an unknown status or carrier, more rows than the limit, a cursor on an empty page)
 * is null: the screen shows a failure, never part of an answer.
 */
export function decodeShipmentPage(body: unknown): ShipmentPage | null {
  if (!hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!hasExactly(data, ['items', 'next_cursor']) || !hasExactly(meta, ['correlation_id', 'limit']))
    return null;
  if (typeof meta.correlation_id !== 'string' || !SAFE_ID.test(meta.correlation_id)) return null;
  const limit = meta.limit;
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 100) return null;
  if (!Array.isArray(data.items) || data.items.length > (limit as number)) return null;
  if (!data.items.every(isItem)) return null;
  if (new Set(data.items.map((item) => item.id.toLowerCase())).size !== data.items.length)
    return null;
  const next = data.next_cursor;
  if (next !== null && !isText(next, 512)) return null;
  // An empty page never continues.
  if (next !== null && data.items.length === 0) return null;
  return { items: data.items, nextCursor: next, correlationId: meta.correlation_id };
}

function correlationOf(response: Response, body: unknown): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id))
    return meta.correlation_id;
  const header = response.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/** True when a 400 names the cursor as refused (D2 `INVALID_CURSOR`). */
function refusedCursor(body: unknown): boolean {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  return (
    Array.isArray(error?.fields) &&
    error.fields.some((f) => isRecord(f) && f.field === 'cursor' && f.code === 'INVALID_CURSOR')
  );
}

/**
 * Read one page of the shop's shipments. A 401 or 403 calls `onLock` as soon as its status line
 * arrives, before any body is read. Server text is never passed to the screen.
 */
export async function fetchShipments(
  token: string,
  filters: ShipmentFilters,
  cursor: string | null,
  onLock: (error: ShipmentListError) => void,
  signal?: AbortSignal
): Promise<ShipmentPage> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/shipments?${shipmentQuery(filters, cursor)}`, {
      cache: 'no-store',
      signal,
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ShipmentListError('unavailable');
  }
  if (response.status === 401 || response.status === 403) {
    const kind = response.status === 401 ? 'session' : 'forbidden';
    const header = response.headers.get('x-correlation-id');
    const locked = new ShipmentListError(kind, header && SAFE_ID.test(header) ? header : null);
    onLock(locked);
    throw locked;
  }
  const body: unknown = await response.json().catch(() => null);
  const correlationId = correlationOf(response, body);
  if (response.status === 200) {
    const page = decodeShipmentPage(body);
    if (page) return page;
  }
  if (response.status === 400) {
    if (cursor && refusedCursor(body)) throw new ShipmentListError('invalid_page', correlationId);
    if (!cursor) throw new ShipmentListError('invalid_filter', correlationId);
  }
  throw new ShipmentListError('unavailable', correlationId);
}

export interface WarehouseOption {
  id: string;
  name: string;
}

/**
 * The shop's warehouses for the filter and the Kho column (GET /api/v1/warehouses, first 100).
 * Optional: any failure or off-shape answer is null and the screen shows short warehouse ids.
 */
export async function fetchWarehouseOptions(
  token: string,
  signal?: AbortSignal
): Promise<WarehouseOption[] | null> {
  try {
    const response = await fetch(`${API_BASE}/api/v1/warehouses?page=1&limit=100`, {
      cache: 'no-store',
      signal,
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    if (response.status !== 200) return null;
    const body: unknown = await response.json().catch(() => null);
    const rows = isRecord(body) ? body.data : null;
    if (!Array.isArray(rows)) return null;
    const options: WarehouseOption[] = [];
    for (const row of rows) {
      if (!isRecord(row) || !isUuid(row.id) || !isText(row.name, 256)) return null;
      options.push({ id: row.id.toLowerCase(), name: row.name });
    }
    return options;
  } catch {
    return null;
  }
}

/** First 8 characters of a warehouse id, shown when its name is unknown. */
export const shortId = (id: string) => id.slice(0, 8);
