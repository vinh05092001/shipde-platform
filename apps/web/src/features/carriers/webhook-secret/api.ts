import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { parseDateTime } from '@/features/shipment-drafts/date-time';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
/** Each A2b webhook-secret command runs in a single DB transaction; slower answers count as lost. */
const CLIENT_TIMEOUT_MS = 20_000;

export const DEFAULT_OVERLAP_SECONDS = 3600;
export const MAX_OVERLAP_SECONDS = 86400;

export type CarrierWebhookSecret = components['schemas']['CarrierWebhookSecret'];
export type CarrierWebhookSecretRotateInput =
  components['schemas']['CarrierWebhookSecretRotateInput'];
export type CarrierWebhookSecretResponse = components['schemas']['CarrierWebhookSecretResponse'];
export type UserProfile = components['schemas']['UserProfile'];

export type WebhookSecretOperation = 'reveal' | 'rotate';

/**
 * `unknown` is the only outcome where a rotate command may have committed on the server without
 * reaching the browser: a retry then replays the exact frozen account, body and Idempotency-Key.
 */
export type WebhookSecretFailure =
  | 'expired'
  | 'forbidden'
  | 'fresh_mfa'
  | 'invalid'
  | 'not_found'
  | 'state_conflict'
  | 'key_conflict'
  | 'unknown';

export type WebhookSecretOutcome =
  | { ok: true; secret: CarrierWebhookSecret; correlationId: string }
  | { ok: false; failure: WebhookSecretFailure; correlationId: string };

export type OwnerCheckOutcome =
  | { kind: 'owner'; correlationId: string }
  | { kind: 'not_owner'; correlationId: string }
  | { kind: 'expired'; correlationId: string }
  | { kind: 'forbidden'; correlationId: string }
  | { kind: 'unavailable'; correlationId: string };

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^(?!.*[a-fA-F0-9]{64})[A-Za-z0-9._:-]{1,128}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const SIGNATURE_PREFIX = /^v[1-9][0-9]{0,5}$/;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{16,128}$/;

const SECRET_KEYS = [
  'account_id',
  'key_version',
  'signature_prefix',
  'secret',
  'secret_encoding',
  'previous_key_version',
  'previous_expires_at',
  'rotated_at',
] as const;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

function randomHex(byteCount: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 128-bit Idempotency-Key compatible with non-secure contexts and A2b printable-ASCII rules. */
export function newWebhookRotateKey(): string {
  return `trk01-wh-rot-${randomHex(16)}`;
}

/** Client-side lookup fallback when a response carries no body meta or x-correlation-id header. */
export function newWebhookRequestId(): string {
  return `trk01-req-${randomHex(12)}`;
}

function correlationOf(res: Response | null, body: unknown, fallback: string): string {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id)) {
    return meta.correlation_id;
  }
  const header = res?.headers.get('x-correlation-id');
  if (header && SAFE_ID.test(header)) return header;
  return fallback;
}

/**
 * Verifies live GET /api/v1/me profile for built-in shop OWNER capability:
 * `role === 'OWNER'`, `custom_role_id === null`, active status (when sent), and matching shop scope.
 */
export function decodeBuiltInOwner(
  body: unknown,
  expectedShopId: string | null
): 'owner' | 'not_owner' | 'invalid' {
  if (!isRecord(body) || !isRecord(body.data)) return 'invalid';
  const data = body.data;
  if (typeof data.id !== 'string' || !UUID.test(data.id)) return 'invalid';
  if (typeof data.role !== 'string') return 'invalid';
  if (!Object.hasOwn(data, 'custom_role_id')) return 'invalid';
  const customRole = data.custom_role_id;
  if (customRole !== null && (typeof customRole !== 'string' || !UUID.test(customRole))) {
    return 'invalid';
  }
  const merchantId = data.merchant_id;
  if (
    merchantId !== undefined &&
    merchantId !== null &&
    (typeof merchantId !== 'string' || !UUID.test(merchantId))
  ) {
    return 'invalid';
  }
  if (data.status !== 'ACTIVE') {
    return 'not_owner';
  }
  if (data.role !== 'OWNER' || customRole !== null) return 'not_owner';
  if (
    !expectedShopId ||
    typeof merchantId !== 'string' ||
    merchantId.toLowerCase() !== expectedShopId.toLowerCase()
  )
    return 'not_owner';
  return 'owner';
}

/**
 * Live built-in shop OWNER check via GET /api/v1/me.
 * Returns `null` when `signal` aborted so callers drop stale/cancelled results.
 */
export async function checkBuiltInShopOwner(
  token: string | null,
  shopId: string | null,
  signal?: AbortSignal
): Promise<OwnerCheckOutcome | null> {
  const requestId = newWebhookRequestId();
  if (!token) return { kind: 'expired', correlationId: requestId };
  const timeout = AbortSignal.timeout(CLIENT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/me`, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    if (signal?.aborted) return null;
    return { kind: 'unavailable', correlationId: requestId };
  }
  const parsed: unknown = await res.json().catch(() => null);
  if (signal?.aborted) return null;
  const correlationId = correlationOf(res, parsed, requestId);
  if (res.status === 401) return { kind: 'expired', correlationId };
  if (res.status === 403) return { kind: 'forbidden', correlationId };
  if (res.status !== 200) return { kind: 'unavailable', correlationId };
  const verdict = decodeBuiltInOwner(parsed, shopId);
  if (verdict === 'invalid') return { kind: 'unavailable', correlationId };
  return { kind: verdict, correlationId };
}

/**
 * Strict closed decoder for CarrierWebhookSecretResponse bound to the requested account, operation
 * and (for rotation) requested overlap bounds.
 */
export function decodeWebhookSecret(
  body: unknown,
  accountId: string,
  operation: WebhookSecretOperation,
  requestedOverlapSeconds?: number
): { ok: true; secret: CarrierWebhookSecret; correlationId: string } | null {
  if (!hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!hasExactly(meta, ['correlation_id'])) return null;
  const correlationId = meta.correlation_id;
  if (typeof correlationId !== 'string' || !SAFE_ID.test(correlationId)) return null;
  if (!hasExactly(data, SECRET_KEYS)) return null;

  const {
    account_id,
    key_version,
    signature_prefix,
    secret,
    secret_encoding,
    previous_key_version,
    previous_expires_at,
    rotated_at,
  } = data;

  if (typeof account_id !== 'string' || !UUID.test(account_id)) return null;
  if (account_id.toLowerCase() !== accountId.toLowerCase()) return null;
  if (typeof key_version !== 'number' || !Number.isSafeInteger(key_version) || key_version < 1) {
    return null;
  }
  if (operation === 'rotate' && key_version < 2) return null;
  if (
    typeof signature_prefix !== 'string' ||
    !SIGNATURE_PREFIX.test(signature_prefix) ||
    signature_prefix !== `v${key_version}`
  ) {
    return null;
  }
  if (typeof secret !== 'string' || !HEX64.test(secret)) return null;
  if (secret_encoding !== 'hex') return null;

  const prevVerNull = previous_key_version === null;
  const prevExpNull = previous_expires_at === null;
  if (prevVerNull !== prevExpNull) return null;
  const rotatedAt = parseDateTime(rotated_at);
  if ((key_version === 1) !== (rotated_at === null)) return null;
  if (rotated_at !== null && rotatedAt === null) return null;
  let overlapMs = 0;
  if (!prevVerNull) {
    if (
      typeof previous_key_version !== 'number' ||
      !Number.isSafeInteger(previous_key_version) ||
      previous_key_version < 1 ||
      previous_key_version !== key_version - 1
    ) {
      return null;
    }
    const expiry = parseDateTime(previous_expires_at);
    if (expiry === null || rotatedAt === null) return null;
    overlapMs = expiry - rotatedAt;
    if (overlapMs <= 0 || overlapMs > MAX_OVERLAP_SECONDS * 1000) return null;
  }

  if (
    operation === 'rotate' &&
    (requestedOverlapSeconds === undefined || overlapMs !== requestedOverlapSeconds * 1000)
  )
    return null;

  return {
    ok: true,
    secret: {
      account_id,
      key_version,
      signature_prefix,
      secret,
      secret_encoding,
      previous_key_version: previous_key_version as number | null,
      previous_expires_at: previous_expires_at as string | null,
      rotated_at: rotated_at as string | null,
    },
    correlationId,
  };
}

/** Decided from the HTTP status line; the error body only refines 403 and 409 canonical codes. */
export function webhookSecretFailureOf(status: number, body: unknown): WebhookSecretFailure {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const code = typeof error?.code === 'string' ? error.code : null;
  if (status === 401) return 'expired';
  if (status === 403) return code === 'MFA_FRESH_AUTH_REQUIRED' ? 'fresh_mfa' : 'forbidden';
  if (status === 400 || status === 413) return 'invalid';
  if (status === 404) return 'not_found';
  if (status === 409) return code === 'IDEMPOTENCY_CONFLICT' ? 'key_conflict' : 'state_conflict';
  return 'unknown';
}

/**
 * POST /api/v1/carrier-accounts/{id}/webhook-secret/reveal (body-free, private no-store).
 * Returns `null` when the caller's `signal` aborted.
 */
export async function revealWebhookSecret(
  token: string | null,
  accountId: string,
  signal?: AbortSignal,
  requestId = newWebhookRequestId()
): Promise<WebhookSecretOutcome | null> {
  if (!UUID.test(accountId)) {
    return { ok: false, failure: 'invalid', correlationId: requestId };
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const timeout = AbortSignal.timeout(CLIENT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/carrier-accounts/${encodeURIComponent(accountId)}/webhook-secret/reveal`,
      {
        method: 'POST',
        headers,
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }
    );
  } catch {
    if (signal?.aborted) return null;
    return { ok: false, failure: 'unknown', correlationId: requestId };
  }
  const parsed: unknown = await res.json().catch(() => null);
  if (signal?.aborted) return null;
  const correlationId = correlationOf(res, parsed, requestId);
  if (res.status === 200) {
    return (
      decodeWebhookSecret(parsed, accountId, 'reveal') ?? {
        ok: false,
        failure: 'unknown',
        correlationId,
      }
    );
  }
  if (res.ok) return { ok: false, failure: 'unknown', correlationId };
  return { ok: false, failure: webhookSecretFailureOf(res.status, parsed), correlationId };
}

export interface RotateWebhookCommand {
  key: string;
  overlapSeconds: number;
  requestId?: string;
}

/**
 * POST /api/v1/carrier-accounts/{id}/webhook-secret/rotate with fixed Idempotency-Key and bounded
 * `overlap_seconds` (`0..86400`). Returns `null` when the caller's `signal` aborted.
 */
export async function rotateWebhookSecret(
  token: string | null,
  accountId: string,
  command: RotateWebhookCommand,
  signal?: AbortSignal
): Promise<WebhookSecretOutcome | null> {
  const requestId = command.requestId ?? newWebhookRequestId();
  if (
    !UUID.test(accountId) ||
    !IDEMPOTENCY_KEY.test(command.key) ||
    !Number.isInteger(command.overlapSeconds) ||
    command.overlapSeconds < 0 ||
    command.overlapSeconds > MAX_OVERLAP_SECONDS
  ) {
    return { ok: false, failure: 'invalid', correlationId: requestId };
  }
  const payload: CarrierWebhookSecretRotateInput = { overlap_seconds: command.overlapSeconds };
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'Idempotency-Key': command.key,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const timeout = AbortSignal.timeout(CLIENT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/carrier-accounts/${encodeURIComponent(accountId)}/webhook-secret/rotate`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }
    );
  } catch {
    if (signal?.aborted) return null;
    return { ok: false, failure: 'unknown', correlationId: requestId };
  }
  const parsed: unknown = await res.json().catch(() => null);
  if (signal?.aborted) return null;
  const correlationId = correlationOf(res, parsed, requestId);
  if (res.status === 200) {
    return (
      decodeWebhookSecret(parsed, accountId, 'rotate', command.overlapSeconds) ?? {
        ok: false,
        failure: 'unknown',
        correlationId,
      }
    );
  }
  if (res.ok) return { ok: false, failure: 'unknown', correlationId };
  return { ok: false, failure: webhookSecretFailureOf(res.status, parsed), correlationId };
}
