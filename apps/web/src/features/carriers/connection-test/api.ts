import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
/** The API admits one new test per account every 30 s (FEAT-CAR-04 D5). */
export const COOLDOWN_SECONDS = 30;
/** The probe is bounded at 5 s server-side; a slower answer is treated as lost, never as a result. */
const CLIENT_TIMEOUT_MS = 20_000;

export type TestResult = NonNullable<
  components['schemas']['CarrierConnectionTestResponse']['data']['result']
>;

/**
 * `settled` failures recorded nothing (or ended the command), so the next press uses a new
 * Idempotency-Key. Every other failure keeps the frozen key, so a retry replays the same test.
 */
export type FailureKind =
  | 'expired'
  | 'forbidden'
  | 'rejected'
  | 'not_found'
  | 'state_conflict'
  | 'key_conflict'
  | 'rate_limited'
  | 'not_configured'
  | 'unavailable';

export type TestOutcome =
  | {
      kind: 'done';
      status: 'SUCCEEDED' | 'FAILED';
      result: TestResult;
      correlationId: string;
    }
  | { kind: 'pending'; correlationId: string }
  | {
      kind: 'failure';
      failure: FailureKind;
      settled: boolean;
      retryAfter: number | null;
      correlationId: string | null;
    };

const SETTLED: readonly FailureKind[] = ['rejected', 'not_found', 'state_conflict', 'key_conflict'];
const ERROR_CODES = [
  'CARRIER_AUTH_REQUIRED',
  'CARRIER_SHOP_NOT_GRANTED',
  'CARRIER_SHOP_UNVERIFIED',
  'CARRIER_RATE_LIMITED',
  'CARRIER_TIMEOUT',
  'CARRIER_UNAVAILABLE',
  'CARRIER_RESPONSE_INVALID',
] as const;
const CAPABILITIES = ['AUTHENTICATE', 'SHOP_ACCESS'] as const;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const oneOf = (v: unknown, values: readonly string[]): v is string =>
  typeof v === 'string' && values.includes(v);

/** Strict RFC 3339 with a real calendar date; Date.parse alone accepts 30 February. */
export function isDateTime(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = RFC3339.exec(v);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= days && hour < 24 && minute < 60 && second < 60
  );
}

function isResult(v: unknown, status: 'SUCCEEDED' | 'FAILED'): v is TestResult {
  const keys = ['account_status', 'checked_at', 'latency_ms', 'error_code', 'capabilities'];
  if (!hasExactly(v, keys)) return false;
  const caps = v.capabilities;
  return (
    typeof v.account_status === 'string' &&
    SAFE_ID.test(v.account_status) &&
    (v.checked_at === null || isDateTime(v.checked_at)) &&
    (v.latency_ms === null ||
      (Number.isSafeInteger(v.latency_ms) && (v.latency_ms as number) >= 0)) &&
    // A success carries no error code; a failure always names its cause.
    (status === 'SUCCEEDED' ? v.error_code === null : oneOf(v.error_code, ERROR_CODES)) &&
    Array.isArray(caps) &&
    caps.every((c) => oneOf(c, CAPABILITIES)) &&
    new Set(caps).size === caps.length
  );
}

function correlationOf(res: Response, body: unknown): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id))
    return meta.correlation_id;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/** Decodes a 202 against the closed CarrierConnectionTestResponse, bound to the tested account. */
export function decodeAccepted(body: unknown, accountId: string): TestOutcome | null {
  if (!hasExactly(body, ['data', 'meta']) || !isRecord(body.meta)) return null;
  const correlationId = body.meta.correlation_id;
  if (typeof correlationId !== 'string' || !SAFE_ID.test(correlationId)) return null;
  const data = body.data;
  if (!hasExactly(data, ['command_id', 'resource_id', 'status', 'result'])) return null;
  if (typeof data.command_id !== 'string' || !UUID.test(data.command_id)) return null;
  if (
    typeof data.resource_id !== 'string' ||
    data.resource_id.toLowerCase() !== accountId.toLowerCase()
  )
    return null;
  if (data.status === 'PENDING')
    return data.result === null ? { kind: 'pending', correlationId } : null;
  if (data.status !== 'SUCCEEDED' && data.status !== 'FAILED') return null;
  if (!isResult(data.result, data.status)) return null;
  return { kind: 'done', status: data.status, result: data.result, correlationId };
}

/** Whole seconds from Retry-After; anything else falls back to the documented cooldown. */
export function retryAfterSeconds(value: string | null): number {
  if (value && /^\d{1,4}$/.test(value)) {
    const seconds = Number(value);
    if (seconds >= 1 && seconds <= 3600) return seconds;
  }
  return COOLDOWN_SECONDS;
}

/** Decided from the status line; the body only refines 409 and 503 by a known error code. */
export function failureOf(status: number, body: unknown): FailureKind {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const code = typeof error?.code === 'string' ? error.code : null;
  if (status === 401) return 'expired';
  if (status === 403) return 'forbidden';
  if (status === 400) return 'rejected';
  if (status === 404) return 'not_found';
  if (status === 409) return code === 'IDEMPOTENCY_CONFLICT' ? 'key_conflict' : 'state_conflict';
  if (status === 429) return 'rate_limited';
  if (status === 503 && code === 'CARRIER_VERIFICATION_UNAVAILABLE') return 'not_configured';
  return 'unavailable';
}

const fail = (
  failure: FailureKind,
  correlationId: string | null,
  retryAfter: number | null = null
): TestOutcome => ({
  kind: 'failure',
  failure,
  settled: SETTLED.includes(failure),
  retryAfter,
  correlationId,
});

/**
 * POST testCarrierAccount. `onForbidden` runs as soon as a 403 status line arrives, before the
 * body is read, so a slow or broken body cannot keep the action unlocked.
 */
export async function testConnection(
  token: string | null,
  accountId: string,
  key: string,
  onForbidden: () => void,
  signal?: AbortSignal
): Promise<TestOutcome> {
  const headers: Record<string, string> = { Accept: 'application/json', 'Idempotency-Key': key };
  if (token) headers.Authorization = `Bearer ${token}`;
  const timeout = AbortSignal.timeout(CLIENT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/carrier-accounts/${encodeURIComponent(accountId)}/test`, {
      method: 'POST',
      headers,
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    return fail('unavailable', null);
  }
  if (res.status === 403) onForbidden();
  const body: unknown = await res.json().catch(() => null);
  const correlationId = correlationOf(res, body);
  if (res.status === 202)
    return decodeAccepted(body, accountId) ?? fail('unavailable', correlationId);
  if (res.ok) return fail('unavailable', correlationId);
  const failure = failureOf(res.status, body);
  const retryAfter =
    failure === 'rate_limited' ? retryAfterSeconds(res.headers.get('retry-after')) : null;
  return fail(failure, correlationId, retryAfter);
}
