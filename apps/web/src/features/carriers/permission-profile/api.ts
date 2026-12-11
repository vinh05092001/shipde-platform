import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { correlationOf } from '../accounts/api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
/** A slower answer is treated as lost, never as a result; the list is then re-read (D-B2). */
const CLIENT_TIMEOUT_MS = 20_000;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type Profile = components['schemas']['CarrierPermissionProfile'];

/**
 * `unknown` means the change may or may not be committed (transport loss, timeout, 5xx, an
 * undocumented status or a 200 that does not match the request). Everything else is definite.
 */
export type ProfileFailure =
  | 'invalid'
  | 'expired'
  | 'forbidden'
  | 'mfa_required'
  | 'not_found'
  | 'unknown';

export type ProfileOutcome =
  | { kind: 'saved'; profile: Profile; correlationId: string }
  | { kind: 'failure'; failure: ProfileFailure; correlationId: string | null };

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** Decided from the status line; the body only tells a fresh-MFA 403 from a plain one. */
export function failureOf(status: number, body: unknown): ProfileFailure {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  if (status === 401) return 'expired';
  if (status === 403)
    return error?.code === 'MFA_FRESH_AUTH_REQUIRED' ? 'mfa_required' : 'forbidden';
  if (status === 400 || status === 413) return 'invalid';
  if (status === 404) return 'not_found';
  return 'unknown';
}

/** A 200 counts only when it names this account and the profile that was requested. */
export function decodeSaved(body: unknown, accountId: string, requested: Profile) {
  if (!isRecord(body) || !isRecord(body.meta)) return null;
  const correlationId = body.meta.correlation_id;
  if (typeof correlationId !== 'string' || !SAFE_ID.test(correlationId)) return null;
  const data = body.data;
  if (!hasExactly(data, ['id', 'permission_profile'])) return null;
  if (typeof data.id !== 'string' || data.id.toLowerCase() !== accountId.toLowerCase()) return null;
  if (data.permission_profile !== requested) return null;
  return { kind: 'saved' as const, profile: requested, correlationId };
}

/** PUT setCarrierPermissionProfile (FEAT-CAR-03 A1). Never throws. */
export async function setPermissionProfile(
  token: string | null,
  accountId: string,
  profile: Profile,
  signal?: AbortSignal
): Promise<ProfileOutcome> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const timeout = AbortSignal.timeout(CLIENT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/carrier-accounts/${encodeURIComponent(accountId)}/permission-profile`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({ permission_profile: profile }),
        cache: 'no-store',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }
    );
  } catch {
    return { kind: 'failure', failure: 'unknown', correlationId: null };
  }
  const body: unknown = await res.json().catch(() => null);
  const correlationId = correlationOf(res, body);
  if (res.status === 200) {
    const saved = decodeSaved(body, accountId, profile);
    if (saved) return saved;
  }
  const failure = res.status === 200 ? 'unknown' : failureOf(res.status, body);
  return { kind: 'failure', failure, correlationId };
}
