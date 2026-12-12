import { sessionFetch as fetch } from '@/lib/session-transport';
import { serverFieldErrors, type FieldErrors } from './form';
import { isDateTime } from '../connection-test/api';

export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const URL_PATH = `${API_BASE}/api/v1/carrier-accounts`;

export interface CarrierAccountSummary {
  id: string;
  carrier_code: string;
  alias: string;
  environment: 'sandbox' | 'production';
  permission_profile: 'OBSERVE' | 'ACTION';
  scope: { shop_id: string; warehouse_id: string | null };
  status: string;
  health: 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'STALE' | 'UNKNOWN';
  /** Older API replicas can omit the newly added field during rollout. */
  credential_expires_at?: string | null;
  created_at: string;
  connected_by_support?: { staff_name: string | null; connected_at: string };
}

/** Every failure is reduced to a kind and a correlation ID; server text is never rendered. */
export type Failure =
  | { kind: 'invalid'; fields: FieldErrors; other: boolean; correlationId: string | null }
  | { kind: 'alias_conflict' | 'key_conflict'; correlationId: string | null }
  // FEAT-ADM-06: the shop's carrier-account limit is reached; nothing was written.
  | { kind: 'limit_reached'; correlationId: string | null }
  | { kind: 'forbidden' | 'expired' | 'mfa_required'; correlationId: string | null }
  // B4: any other 4xx is a definite rejection of this request.
  | { kind: 'rejected'; correlationId: string | null }
  // D1: the verification service is closed, so nothing was written.
  | { kind: 'unavailable'; correlationId: string | null }
  // Transport loss or server failure after sending: the command may or may not be committed.
  | { kind: 'unknown'; correlationId: string | null };

export type Result<T> = { ok: true; data: T } | ({ ok: false } & Failure);

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function correlationOf(res: Response, body: unknown): string | null {
  const meta = body && typeof body === 'object' ? (body as { meta?: unknown }).meta : null;
  const fromBody =
    meta && typeof meta === 'object' ? (meta as { correlation_id?: unknown }).correlation_id : null;
  const id = typeof fromBody === 'string' ? fromBody : res.headers.get('x-correlation-id');
  return id && SAFE_ID.test(id) ? id : null;
}

function failure(res: Response, body: unknown): Failure {
  const correlationId = correlationOf(res, body);
  const error =
    body && typeof body === 'object' ? (body as { error?: Record<string, unknown> }).error : null;
  const code = error && typeof error.code === 'string' ? error.code : '';
  if (res.status === 401) return { kind: 'expired', correlationId };
  if (res.status === 403)
    return {
      kind: code === 'MFA_FRESH_AUTH_REQUIRED' ? 'mfa_required' : 'forbidden',
      correlationId,
    };
  if (res.status === 400)
    return { kind: 'invalid', ...serverFieldErrors(error?.fields), correlationId };
  if (res.status === 409 && code === 'SHOP_LIMIT_REACHED')
    return { kind: 'limit_reached', correlationId };
  if (res.status === 409)
    return {
      kind: code === 'CARRIER_ACCOUNT_ALIAS_CONFLICT' ? 'alias_conflict' : 'key_conflict',
      correlationId,
    };
  if (res.status === 503 && code === 'CARRIER_VERIFICATION_UNAVAILABLE')
    return { kind: 'unavailable', correlationId };
  if (res.status >= 400 && res.status < 500) return { kind: 'rejected', correlationId };
  // 5xx, or a status the A1 contract never sends: the command may have been committed.
  return { kind: 'unknown', correlationId };
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
export const oneOf = (v: unknown, values: readonly string[]) =>
  typeof v === 'string' && values.includes(v);

/**
 * A1 envelope: `{ data, meta: { correlation_id } }` with the exact success status. Anything else
 * is not a success; for a command it means the outcome is unknown, so the key is kept (B4).
 */
export async function send<T>(
  input: string,
  init: RequestInit,
  status: number,
  valid: (data: unknown) => boolean
): Promise<Result<T>> {
  let res: Response;
  try {
    res = await fetch(input, { ...init, cache: 'no-store' });
  } catch {
    return { ok: false, kind: 'unknown', correlationId: null };
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, ...failure(res, body) };
  const metaOk =
    isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string';
  if (res.status !== status || !metaOk || !valid(body.data))
    return { ok: false, kind: 'unknown', correlationId: correlationOf(res, body) };
  return { ok: true, data: body.data as T };
}

/** CarrierAccountSummary is a closed schema: a row the UI cannot fully explain is malformed. */
const isAccount = (v: unknown) =>
  isObject(v) &&
  isUuid(v.id) &&
  oneOf(v.carrier_code, ['GHN', 'GHTK', 'VIETTEL_POST', 'JT']) &&
  typeof v.alias === 'string' &&
  oneOf(v.environment, ['sandbox', 'production']) &&
  oneOf(v.permission_profile, ['OBSERVE', 'ACTION']) &&
  isObject(v.scope) &&
  isUuid(v.scope.shop_id) &&
  (v.scope.warehouse_id === null || isUuid(v.scope.warehouse_id)) &&
  typeof v.status === 'string' &&
  oneOf(v.health, ['HEALTHY', 'DEGRADED', 'DOWN', 'STALE', 'UNKNOWN']) &&
  (v.credential_expires_at == null ||
    (isDateTime(v.credential_expires_at) &&
      Number.isFinite(Date.parse(v.credential_expires_at)))) &&
  typeof v.created_at === 'string' &&
  (v.connected_by_support === undefined ||
    (isObject(v.connected_by_support) &&
      (v.connected_by_support.staff_name === null ||
        typeof v.connected_by_support.staff_name === 'string') &&
      isDateTime(v.connected_by_support.connected_at) &&
      Number.isFinite(Date.parse(v.connected_by_support.connected_at))));
/** A1 accepts a connect with 202 and a PENDING command; nothing else counts as queued. */
const isAccepted = (v: unknown) =>
  isObject(v) && isUuid(v.command_id) && isUuid(v.resource_id) && v.status === 'PENDING';

export function headers(token: string | null, extra: Record<string, string> = {}) {
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

export const ACCOUNT_PAGE_SIZE = 50;
export const LAST_ACCOUNT_PAGE = 100_000;

export function listAccounts(token: string | null, page = 1) {
  return send<CarrierAccountSummary[]>(
    page === 1 ? URL_PATH : `${URL_PATH}?page=${page}&page_size=${ACCOUNT_PAGE_SIZE}`,
    { headers: headers(token) },
    200,
    (data) => Array.isArray(data) && data.every(isAccount)
  );
}

export interface AccountWarehouse {
  id: string;
  code: string;
  name: string;
}

export async function listAccountWarehouses(token: string | null, shopId: string) {
  const result = await send<AccountWarehouse[]>(
    `${API_BASE}/api/v1/warehouses`,
    { headers: headers(token) },
    200,
    (data) =>
      Array.isArray(data) &&
      data.every(
        (row) =>
          isObject(row) &&
          row.merchant_id === shopId &&
          isUuid(row.id) &&
          typeof row.code === 'string' &&
          typeof row.name === 'string'
      )
  );
  if (!result.ok) return result;
  return { ok: true as const, data: result.data.map(({ id, code, name }) => ({ id, code, name })) };
}

/** The same key and body are resent on retry, so a lost acknowledgement cannot add an account. */
export function connectAccount(
  token: string | null,
  key: string,
  body: object,
  supportShopId?: string
) {
  return send<{ command_id: string; resource_id: string; status: string }>(
    supportShopId ? supportAccountsUrl(supportShopId) : URL_PATH,
    {
      method: 'POST',
      headers: headers(token, { 'Idempotency-Key': key }),
      body: JSON.stringify(body),
    },
    202,
    isAccepted
  );
}

export const supportAccountsUrl = (id: string) =>
  `${API_BASE}/api/v1/admin/shops/${encodeURIComponent(id)}/carrier-accounts`;

export { isAccount };

/** getRandomValues also works outside secure contexts, unlike randomUUID. */
export function newIdempotencyKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `car02-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
