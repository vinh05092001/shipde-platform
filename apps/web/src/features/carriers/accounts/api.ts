import { serverFieldErrors, type FieldErrors } from './form';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const URL_PATH = `${API_BASE}/api/v1/carrier-accounts`;

export interface CarrierAccountSummary {
  id: string;
  carrier_code: string;
  alias: string;
  environment: string;
  permission_profile: string;
  scope: { shop_id: string; warehouse_id: string | null };
  status: string;
  health: string;
  created_at: string;
}

/** Every failure is reduced to a kind and a correlation ID; server text is never rendered. */
export type Failure =
  | { kind: 'invalid'; fields: FieldErrors; other: boolean; correlationId: string | null }
  | { kind: 'alias_conflict' | 'key_conflict'; correlationId: string | null }
  | { kind: 'forbidden' | 'expired'; correlationId: string | null }
  // B4: any other 4xx is a definite rejection of this request.
  | { kind: 'rejected'; correlationId: string | null }
  // D1: the verification service is closed, so nothing was written.
  | { kind: 'unavailable'; correlationId: string | null }
  // Transport loss or server failure after sending: the command may or may not be committed.
  | { kind: 'unknown'; correlationId: string | null };

export type Result<T> = { ok: true; data: T } | ({ ok: false } & Failure);

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function correlationOf(res: Response, body: unknown): string | null {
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
  if (res.status === 403) return { kind: 'forbidden', correlationId };
  if (res.status === 400)
    return { kind: 'invalid', ...serverFieldErrors(error?.fields), correlationId };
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

const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const strings = (v: Record<string, unknown>, keys: string[]) =>
  keys.every((k) => typeof v[k] === 'string');

/** A1 envelope: `{ data, meta: { correlation_id } }`. Anything else is not a success. */
async function send<T>(
  input: string,
  init: RequestInit,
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
  if (!isObject(body) || !isObject(body.meta) || !valid(body.data))
    return { ok: false, kind: 'unknown', correlationId: correlationOf(res, body) };
  return { ok: true, data: body.data as T };
}

const isAccount = (v: unknown) =>
  isObject(v) &&
  strings(v, ['id', 'carrier_code', 'alias', 'environment', 'permission_profile', 'status']) &&
  isObject(v.scope);
const isCommand = (v: unknown) =>
  isObject(v) && strings(v, ['command_id', 'resource_id', 'status']);

function headers(token: string | null, extra: Record<string, string> = {}) {
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

export function listAccounts(token: string | null) {
  return send<CarrierAccountSummary[]>(
    URL_PATH,
    { headers: headers(token) },
    (data) => Array.isArray(data) && data.every(isAccount)
  );
}

/** The same key and body are resent on retry, so a lost acknowledgement cannot add an account. */
export function connectAccount(token: string | null, key: string, body: object) {
  return send<{ command_id: string; resource_id: string; status: string }>(
    URL_PATH,
    {
      method: 'POST',
      headers: headers(token, { 'Idempotency-Key': key }),
      body: JSON.stringify(body),
    },
    isCommand
  );
}

/** getRandomValues also works outside secure contexts, unlike randomUUID. */
export function newIdempotencyKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `car02-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
