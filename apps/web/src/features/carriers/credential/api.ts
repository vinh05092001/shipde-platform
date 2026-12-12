import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
/** The A1 command is one database transaction; a slower answer is treated as lost, never as a result. */
const CLIENT_TIMEOUT_MS = 20_000;

export type LifecycleResult = components['schemas']['CarrierCredentialLifecycleResult'];
export type CredentialOperation = 'rotate' | 'revoke';

/**
 * `unknown` is the only kind whose command may have been committed: a rotation retry then replays
 * the frozen key and token. Every other failure is a definite answer and ends the command.
 */
export type CredentialFailure =
  | 'expired'
  | 'forbidden'
  | 'fresh_mfa'
  | 'invalid'
  | 'not_found'
  | 'state_conflict'
  | 'key_conflict'
  | 'unknown';

export type CredentialOutcome =
  | { ok: true; result: LifecycleResult; correlationId: string }
  | { ok: false; failure: CredentialFailure; correlationId: string | null };

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

function correlationOf(res: Response, body: unknown): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id))
    return meta.correlation_id;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/**
 * Decodes a 200 against the closed CarrierCredentialLifecycleResponse, bound to the account and
 * the operation: a rotation commits TESTING with a version, a revocation REVOKED with none.
 */
export function decodeLifecycle(
  body: unknown,
  accountId: string,
  operation: CredentialOperation
): CredentialOutcome | null {
  if (!isRecord(body) || !hasExactly(body.data, ['id', 'status', 'credential_version']))
    return null;
  const correlationId = isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof correlationId !== 'string' || !SAFE_ID.test(correlationId)) return null;
  const { id, status, credential_version: version } = body.data;
  if (typeof id !== 'string' || id.toLowerCase() !== accountId.toLowerCase()) return null;
  const consistent =
    operation === 'rotate'
      ? status === 'TESTING' && Number.isSafeInteger(version) && (version as number) >= 1
      : status === 'REVOKED' && version === null;
  if (!consistent) return null;
  return { ok: true, result: body.data as LifecycleResult, correlationId };
}

/** Decided from the status line; the body only refines 403 and 409 by a known error code. */
export function credentialFailureOf(status: number, body: unknown): CredentialFailure {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const code = typeof error?.code === 'string' ? error.code : null;
  if (status === 401) return 'expired';
  if (status === 403) return code === 'MFA_FRESH_AUTH_REQUIRED' ? 'fresh_mfa' : 'forbidden';
  if (status === 400 || status === 413) return 'invalid';
  if (status === 404) return 'not_found';
  if (status === 409) return code === 'IDEMPOTENCY_CONFLICT' ? 'key_conflict' : 'state_conflict';
  return 'unknown';
}

/** POST .../credential/rotate or .../credential/revoke; the token is sent once, in the body only. */
export async function sendCredentialCommand(
  token: string | null,
  accountId: string,
  command: { operation: 'rotate'; key: string; credential: string } | { operation: 'revoke' },
  signal?: AbortSignal,
  supportShopId?: string
): Promise<CredentialOutcome> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: string | undefined;
  if (command.operation === 'rotate') {
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = command.key;
    body = JSON.stringify({ credential: { token: command.credential } });
  }
  const timeout = AbortSignal.timeout(CLIENT_TIMEOUT_MS);
  const prefix = supportShopId ? `admin/shops/${encodeURIComponent(supportShopId)}/` : '';
  const path = `${encodeURIComponent(accountId)}/credential/${command.operation}`;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/${prefix}carrier-accounts/${path}`, {
      method: 'POST',
      headers,
      body,
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    return { ok: false, failure: 'unknown', correlationId: null };
  }
  const parsed: unknown = await res.json().catch(() => null);
  const correlationId = correlationOf(res, parsed);
  if (res.status === 200)
    return (
      decodeLifecycle(parsed, accountId, command.operation) ?? {
        ok: false,
        failure: 'unknown',
        correlationId,
      }
    );
  if (res.ok) return { ok: false, failure: 'unknown', correlationId };
  return { ok: false, failure: credentialFailureOf(res.status, parsed), correlationId };
}

/** 128 random bits; getRandomValues also works outside a secure context, unlike randomUUID. */
export function newRotationKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `car05-rotate-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
