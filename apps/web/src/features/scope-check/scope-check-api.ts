import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';

export type CheckScopeRequest = components['schemas']['CheckScopeRequest'];
export type CheckScopeData = components['schemas']['CheckScopeResponse']['data'];

export type CheckScopeResult = {
  data: CheckScopeData;
  correlationId: string | null;
};

export type ScopeCheckFailure = 'expired' | 'forbidden' | 'validation' | 'unavailable';

export class ScopeCheckError extends Error {
  constructor(
    readonly kind: ScopeCheckFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'ScopeCheckError';
  }
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SCOPE_LEN = 64;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const hasControlOrHtml = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return value.includes('<') || value.includes('>');
};

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((item) => typeof item === 'string' && item.length <= MAX_SCOPE_LEN);

/** The form field a validation message belongs to (event audit 08/12: mark and focus it). */
export type ScopeCheckField = 'storeId' | 'warehouseId' | 'carrierAccountId';

export function validateScopeCheckForm(input: {
  storeId: string;
  warehouseId: string;
  carrierAccountId: string;
}):
  | { ok: true; payload: CheckScopeRequest }
  | { ok: false; message: string; field: ScopeCheckField } {
  const store = input.storeId.trim();
  const warehouse = input.warehouseId.trim();
  const carrier = input.carrierAccountId.trim();

  if (!store && !warehouse && !carrier) {
    return {
      ok: false,
      message: 'Vui lòng nhập ít nhất một mã chi nhánh, kho hàng hoặc tài khoản vận chuyển.',
      field: 'storeId',
    };
  }

  for (const [label, value, field] of [
    ['Mã chi nhánh', store, 'storeId'],
    ['Mã kho hàng', warehouse, 'warehouseId'],
    ['Mã tài khoản vận chuyển', carrier, 'carrierAccountId'],
  ] as const) {
    if (!value) continue;
    if (value.length > MAX_SCOPE_LEN) {
      return { ok: false, message: `${label} tối đa ${MAX_SCOPE_LEN} ký tự.`, field };
    }
    if (hasControlOrHtml(value)) {
      return { ok: false, message: `${label} chứa ký tự không hợp lệ.`, field };
    }
  }

  const payload: CheckScopeRequest = {};
  if (store) payload.store_id = store;
  if (warehouse) payload.warehouse_id = warehouse;
  if (carrier) payload.carrier_account_id = carrier;
  return { ok: true, payload };
}

export function decodeCheckScopeResponse(body: unknown): CheckScopeResult | null {
  if (!isRecord(body) || !isRecord(body.data)) return null;
  const d = body.data;
  if (typeof d.authorized !== 'boolean') return null;
  if (typeof d.user_id !== 'string' || !UUID.test(d.user_id)) return null;
  if (typeof d.role !== 'string' || d.role.length === 0 || d.role.length > 64) return null;
  if (
    !isStringArray(d.store_scopes) ||
    !isStringArray(d.warehouse_scopes) ||
    !isStringArray(d.carrier_account_scopes)
  ) {
    return null;
  }
  const metaCorr = isRecord(body.meta) ? body.meta.correlation_id : null;
  const correlationId = typeof metaCorr === 'string' && SAFE_ID.test(metaCorr) ? metaCorr : null;
  return {
    data: {
      authorized: d.authorized,
      user_id: d.user_id,
      role: d.role,
      store_scopes: d.store_scopes,
      warehouse_scopes: d.warehouse_scopes,
      carrier_account_scopes: d.carrier_account_scopes,
    },
    correlationId,
  };
}

export function scopeCheckFailureOf(status: number): ScopeCheckFailure {
  if (status === 401) return 'expired';
  if (status === 403) return 'forbidden';
  if (status === 400) return 'validation';
  return 'unavailable';
}

function correlationOf(body: unknown, res: Response | null): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res?.headers.get('x-correlation-id') ?? null;
  return header && SAFE_ID.test(header) ? header : null;
}

export async function checkUserScope(
  token: string,
  payload: CheckScopeRequest,
  onExpired: () => void,
  signal: AbortSignal
): Promise<CheckScopeResult> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/users/check-scope`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ScopeCheckError('unavailable', null);
  }

  const body: unknown = await res.json().catch(() => null);
  const correlationId = correlationOf(body, res);
  if (res.status === 401) {
    onExpired();
    throw new ScopeCheckError('expired', correlationId);
  }
  if (res.status !== 200) {
    throw new ScopeCheckError(scopeCheckFailureOf(res.status), correlationId);
  }
  const decoded = decodeCheckScopeResponse(body);
  if (!decoded) {
    throw new ScopeCheckError('unavailable', correlationId);
  }
  return {
    data: decoded.data,
    correlationId: decoded.correlationId ?? correlationId,
  };
}
