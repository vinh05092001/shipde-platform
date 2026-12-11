import { sessionFetch as fetch } from '@/lib/session-transport';
import type { PickupRequest } from '@shipde/contracts';
import { decodeRequest } from '../pickup-handover/handover-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const PICKUP_REQUESTS_PATH = '/pickup-requests';
const CLIENT_TIMEOUT_MS = 20_000;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type PickupStatus = PickupRequest['status'];
export type ListFailure =
  | 'expired'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'cancel_not_allowed'
  | 'unavailable';

/** Carries a kind and a lookup code only; server text is never shown (D14). */
export class PickupListError extends Error {
  constructor(
    readonly kind: ListFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'PickupListError';
  }
}

export interface ListQuery {
  date: string;
  status: PickupStatus | null;
  warehouseId?: string | null;
}

export interface WarehouseOption {
  id: string;
  name: string;
  code: string;
}

export interface ListPage {
  items: PickupRequest[];
  nextCursor: string | null;
  correlationId: string;
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** Today's calendar date in Vietnam (UTC+7, no DST), the API's pickup-date clock (D3). */
export const vietnamToday = (now = new Date()) =>
  new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

export function isDate(v: string) {
  const time = Date.parse(`${v}T00:00:00.000Z`);
  return DATE.test(v) && Number.isFinite(time) && new Date(time).toISOString().startsWith(v);
}

/**
 * D13: strict decode of PickupRequestListEnvelope. Every item passes the handover screen's
 * `decodeRequest`, belongs to the asked date (and status), and appears once; otherwise null.
 */
export function decodePage(body: unknown, query: ListQuery): ListPage | null {
  if (!hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!hasExactly(meta, ['correlation_id', 'next_cursor']) || !Array.isArray(data)) return null;
  const id = meta.correlation_id;
  const next = meta.next_cursor;
  if (typeof id !== 'string' || !SAFE_ID.test(id) || data.length > 100) return null;
  if (next !== null && (typeof next !== 'string' || !CURSOR.test(next))) return null;
  const items: PickupRequest[] = [];
  for (const raw of data) {
    const itemId = isRecord(raw) && typeof raw.id === 'string' ? raw.id : '';
    const item = decodeRequest({ data: raw, meta: { correlation_id: id } }, itemId)?.data;
    if (!item || item.pickup_date !== query.date) return null;
    if (query.status && item.status !== query.status) return null;
    if (query.warehouseId && item.warehouse_id.toLowerCase() !== query.warehouseId.toLowerCase())
      return null;
    items.push(item);
  }
  if (new Set(items.map((i) => i.id.toLowerCase())).size !== items.length) return null;
  return { items, nextCursor: next, correlationId: id };
}

const KIND_BY_STATUS: Record<number, ListFailure> = {
  400: 'invalid',
  401: 'expired',
  403: 'forbidden',
  404: 'not_found',
};

/** The failure an error answer stands for: by status line, 409 by its code. */
export function failureOf(status: number, body: unknown): ListFailure {
  if (status === 409) {
    const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
    return code === 'PICKUP_CANCEL_NOT_ALLOWED' ? 'cancel_not_allowed' : 'unavailable';
  }
  return KIND_BY_STATUS[status] ?? 'unavailable';
}

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

export interface Call {
  token: string;
  onExpired: () => void;
  signal: AbortSignal;
}

async function call<T>(
  c: Call,
  path: string,
  decode: (body: unknown) => T | null,
  method: 'GET' | 'POST'
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, {
      method,
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${c.token}` },
      signal: AbortSignal.any([c.signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (c.signal.aborted) throw error;
    throw new PickupListError('unavailable', null);
  }
  if (res.status === 401) c.onExpired();
  const body: unknown = await res.json().catch(() => null);
  if (c.signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (res.status !== 200)
    throw new PickupListError(failureOf(res.status, body), correlationOf(body, res));
  const decoded = decode(body);
  if (!decoded) throw new PickupListError('unavailable', correlationOf(body, res));
  return decoded;
}

/** listPickupRequests for one date and the selected filters, from `cursor` when given (D13). */
export function listRequests(c: Call, query: ListQuery, cursor: string | null) {
  const params = new URLSearchParams({ pickup_date: query.date });
  if (query.status) params.set('status', query.status);
  if (query.warehouseId) params.set('warehouse_id', query.warehouseId);
  if (cursor) params.set('cursor', cursor);
  return call(c, `${PICKUP_REQUESTS_PATH}?${params}`, (body) => decodePage(body, query), 'GET');
}

/** The unpaged directory includes all granted warehouses, including historical pickup locations. */
export function listWarehouseOptions(c: Call, merchantId: string) {
  return call(
    c,
    '/warehouses',
    (body) => {
      if (!isRecord(body) || body.success !== true || !Array.isArray(body.data)) return null;
      if (!isRecord(body.meta) || body.meta.limit !== null || body.meta.total !== body.data.length)
        return null;
      const options = new Map<string, WarehouseOption>();
      for (const row of body.data) {
        if (
          !isRecord(row) ||
          row.merchant_id !== merchantId ||
          typeof row.id !== 'string' ||
          !UUID.test(row.id) ||
          typeof row.name !== 'string' ||
          !row.name.trim() ||
          typeof row.code !== 'string' ||
          !row.code.trim()
        )
          return null;
        const id = row.id.toLowerCase();
        if (options.has(id)) return null;
        options.set(id, { id, name: row.name, code: row.code });
      }
      return [...options.values()];
    },
    'GET'
  );
}

/** cancelPickupRequest: no body, no Idempotency-Key; only a CANCELLED answer for `id` counts (D14). */
export function cancelRequest(c: Call, id: string) {
  const decode = (body: unknown) => {
    const answer = decodeRequest(body, id);
    return answer?.data.status === 'CANCELLED' ? answer : null;
  };
  return call(c, `${PICKUP_REQUESTS_PATH}/${encodeURIComponent(id)}/cancel`, decode, 'POST');
}
