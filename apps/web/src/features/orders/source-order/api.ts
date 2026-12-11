import { readBrowserSession, sessionFetch as fetch } from '@/lib/session-transport';
import type {
  ShopProfile,
  SourceOrder,
  SourceOrderCreateInput,
  SourceOrderListResponse,
} from '@shipde/contracts';
import { fieldMessage } from './field-messages';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export interface WarehouseOption {
  latitude?: number | null;
  longitude?: number | null;
  id: string;
  code: string;
  name: string;
  is_default: boolean;
  canonical_address?: {
    province_code: string;
    district_code: string | null;
    ward_code: string | null;
    reference_version: string;
  } | null;
}

/**
 * A failed call. `status` 0 means no response arrived, so the outcome of a create is unknown.
 * `correlationId` is the server's lookup id (body, else the `x-correlation-id` header); without a
 * response, `requestId` is the browser's id for the call (a create's Idempotency-Key).
 */
export class OrderRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly correlationId?: string,
    readonly fields: Record<string, string> = {},
    readonly requestId?: string
  ) {
    super(code ?? `HTTP ${status}`);
  }
}

/** 32 hex characters from the CSPRNG; `randomUUID` would need a secure context. */
export function newRequestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = { 'Content-Type': 'application/json', ...extra };
  const token = typeof window === 'undefined' ? null : readBrowserSession();
  if (token) out.Authorization = `Bearer ${token}`;
  return out;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Reads the canonical envelope; only string codes and field paths are used, never server text. */
async function failure(res: Response, requestId: string): Promise<OrderRequestError> {
  const body = (await res.json().catch(() => null)) as {
    error?: { code?: unknown; fields?: unknown };
    meta?: { correlation_id?: unknown };
  } | null;
  const fields: Record<string, string> = Object.create(null);
  const list = Array.isArray(body?.error?.fields) ? body.error.fields : [];
  for (const entry of list as { field?: unknown; code?: unknown }[]) {
    const path = text(entry?.field);
    if (!path) continue;
    const field = path.startsWith('address.canonical.') ? 'address.canonical' : path;
    if (!Object.hasOwn(fields, field)) fields[field] = fieldMessage(field, text(entry.code));
  }
  const correlationId =
    text(body?.meta?.correlation_id) || res.headers.get('x-correlation-id') || undefined;
  return new OrderRequestError(
    res.status,
    text(body?.error?.code),
    correlationId,
    fields,
    requestId
  );
}

async function send<T>(path: string, init?: RequestInit, requestId = newRequestId()): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, init);
  } catch {
    throw new OrderRequestError(0, undefined, undefined, {}, requestId);
  }
  if (!res.ok) throw await failure(res, requestId);
  try {
    return (await res.json()) as T;
  } catch {
    // A broken success body leaves the outcome unknown; keep the server's id for the lookup.
    const correlationId = res.headers.get('x-correlation-id') || undefined;
    throw new OrderRequestError(0, undefined, correlationId, {}, requestId);
  }
}

/** Any other thrown value reads as an unknown outcome. */
export function requestError(error: unknown): OrderRequestError {
  return error instanceof OrderRequestError ? error : new OrderRequestError(0);
}

/** Active warehouses the user can see; the API decides scope. */
export async function fetchSenderWarehouses(): Promise<WarehouseOption[]> {
  const body = await send<{ data?: WarehouseOption[] }>('/warehouses?status=active&limit=100', {
    headers: headers(),
  });
  return Array.isArray(body.data) ? body.data : [];
}

/**
 * The user's profile default warehouse (FEAT-PRO-01 `GET /me/preferences`), or null when none is
 * set or it cannot be read. Never throws: the form then falls back to the shop default.
 */
export async function fetchPreferredWarehouseId(): Promise<string | null> {
  try {
    const body = await send<{ data?: { default_warehouse_id?: unknown } }>('/me/preferences', {
      headers: headers(),
    });
    const id = body?.data?.default_warehouse_id;
    return typeof id === 'string' && id !== '' ? id : null;
  } catch {
    return null;
  }
}

/** The shop's optional operational default, using the same profile endpoint as Settings. */
export async function fetchShopDefaultFeePayer(): Promise<ShopProfile['default_fee_payer'] | null> {
  try {
    const body = await send<{ data?: Pick<ShopProfile, 'default_fee_payer'> }>('/shops/profile', {
      headers: headers(),
      signal: AbortSignal.timeout(4_000),
    });
    return body?.data?.default_fee_payer ?? null;
  } catch {
    return null;
  }
}

export async function createSourceOrder(
  input: SourceOrderCreateInput,
  key: string
): Promise<SourceOrder> {
  const body = await send<{ data: SourceOrder }>(
    '/orders',
    { method: 'POST', headers: headers({ 'Idempotency-Key': key }), body: JSON.stringify(input) },
    key
  );
  return body.data;
}

/** One warehouse by id, to name an order's sender warehouse; null when it cannot be read. */
export async function fetchWarehouse(id: string): Promise<WarehouseOption | null> {
  try {
    const body = await send<{ data?: WarehouseOption }>(`/warehouses/${encodeURIComponent(id)}`, {
      headers: headers(),
    });
    return body.data && body.data.id === id ? body.data : null;
  } catch {
    return null;
  }
}

export async function fetchSourceOrder(id: string): Promise<SourceOrder> {
  const body = await send<{ data: SourceOrder }>(`/orders/${encodeURIComponent(id)}`, {
    headers: headers(),
  });
  return body.data;
}

/** Filters GET /orders accepts without extra grants (the phone filter needs pii:unmask). */
export interface SourceOrderListFilters {
  source_order_code?: string;
  recipient_name?: string;
  /** YYYY-MM-DD, Vietnam calendar day. */
  created_from?: string;
  created_to?: string;
}

/** One page of the shop's source orders in the reader's scope, newest first (FEAT-SRC-01 A2). */
export async function listSourceOrders(
  filters: SourceOrderListFilters,
  page: number,
  pageSize: number,
  signal?: AbortSignal
): Promise<SourceOrderListResponse> {
  const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  for (const [key, value] of Object.entries(filters)) {
    if (typeof value === 'string' && value.trim() !== '') query.set(key, value.trim());
  }
  return send<SourceOrderListResponse>(`/orders?${query}`, { headers: headers(), signal });
}
