import type { SourceOrder, SourceOrderInput } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export interface WarehouseOption {
  id: string;
  code: string;
  name: string;
  is_default: boolean;
}

/** A failed call. `status` 0 means no response arrived, so the outcome of a create is unknown. */
export class OrderRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly correlationId?: string,
    readonly fields: Record<string, string> = {}
  ) {
    super(code ?? `HTTP ${status}`);
  }
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = { 'Content-Type': 'application/json', ...extra };
  const token = typeof window === 'undefined' ? null : localStorage.getItem('shipde_token');
  if (token) out.Authorization = `Bearer ${token}`;
  return out;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Reads the canonical envelope; only string codes, messages and field paths are trusted. */
async function failure(res: Response): Promise<OrderRequestError> {
  const body = (await res.json().catch(() => null)) as {
    error?: { code?: unknown; fields?: unknown };
    meta?: { correlation_id?: unknown };
  } | null;
  const fields: Record<string, string> = Object.create(null);
  const list = Array.isArray(body?.error?.fields) ? body.error.fields : [];
  for (const entry of list as { field?: unknown; message?: unknown }[]) {
    const field = text(entry?.field);
    if (field && !Object.hasOwn(fields, field))
      fields[field] = text(entry.message) ?? 'Không hợp lệ';
  }
  return new OrderRequestError(
    res.status,
    text(body?.error?.code),
    text(body?.meta?.correlation_id),
    fields
  );
}

async function send<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, init);
  } catch {
    throw new OrderRequestError(0);
  }
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

/** Any other thrown value (a broken response body, say) reads as an unknown outcome. */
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

export async function createSourceOrder(
  input: SourceOrderInput,
  key: string
): Promise<SourceOrder> {
  const body = await send<{ data: SourceOrder }>('/orders', {
    method: 'POST',
    headers: headers({ 'Idempotency-Key': key }),
    body: JSON.stringify(input),
  });
  return body.data;
}

export async function fetchSourceOrder(id: string): Promise<SourceOrder> {
  const body = await send<{ data: SourceOrder }>(`/orders/${encodeURIComponent(id)}`, {
    headers: headers(),
  });
  return body.data;
}
