import { sessionFetch as fetch } from '@/lib/session-transport';
import { isUuid, type MfaResetCommand } from './mfa-reset-command';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export type MfaResetFailure =
  | 'unauthenticated'
  | 'forbidden'
  /** 403 MFA_FRESH_AUTH_REQUIRED: the admin's own session has not passed MFA. */
  | 'fresh_mfa_required'
  | 'not_found'
  /** 400: nothing changed, for example the user has no active factor. */
  | 'rejected'
  | 'conflict'
  /** No usable answer, so the reset may or may not have been committed. */
  | 'unavailable';

/** Carries only a kind and a lookup code. Server text is never shown. */
export class MfaResetError extends Error {
  constructor(
    readonly kind: MfaResetFailure,
    readonly correlationId: string
  ) {
    super(kind);
    this.name = 'MfaResetError';
  }
}

export interface MfaResetSuccess {
  revokedSessions: number;
  correlationId: string;
}

/** Decided from the status alone, before the body is read, so a broken body cannot unlock. */
const KIND_BY_STATUS: Record<number, MfaResetFailure> = {
  400: 'rejected',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
};

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Closed schema: exactly these keys, nothing more. */
function hasExactly(value: unknown, keys: string[]): value is Json {
  return (
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function correlationOf(body: unknown, response: Response, fallback: string): string {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  const fromMeta = meta?.correlation_id;
  if (typeof fromMeta === 'string' && SAFE_ID.test(fromMeta)) return fromMeta;
  const fromHeader = response.headers.get('x-correlation-id');
  if (fromHeader && SAFE_ID.test(fromHeader)) return fromHeader;
  return fallback;
}

/** MfaAdminResetResponse, checked strictly and bound to the user the command named. */
function parseSuccess(body: unknown, targetId: string): number | null {
  if (!hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!hasExactly(meta, ['correlation_id']) || typeof meta.correlation_id !== 'string') return null;
  if (!meta.correlation_id) return null;
  if (!hasExactly(data, ['target_user_id', 'reset', 'revoked_sessions_count', 'message'])) {
    return null;
  }
  if (!isUuid(data.target_user_id)) return null;
  if (data.target_user_id.toLowerCase() !== targetId.toLowerCase()) return null;
  if (data.reset !== true || typeof data.message !== 'string') return null;
  const count = data.revoked_sessions_count;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null;
  return count;
}

/** POST /api/v1/users/{user_id}/mfa/reset with the command's fixed body and Idempotency-Key. */
export async function postMfaReset(
  token: string,
  command: MfaResetCommand,
  signal: AbortSignal
): Promise<MfaResetSuccess> {
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}/api/v1/users/${encodeURIComponent(command.target.id)}/mfa/reset`,
      {
        method: 'POST',
        cache: 'no-store',
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': command.idempotencyKey,
        },
        body: JSON.stringify({ reason: command.reason }),
      }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    throw new MfaResetError('unavailable', command.requestId);
  }

  const failure: MfaResetFailure | null = response.ok
    ? null
    : (KIND_BY_STATUS[response.status] ?? 'unavailable');
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const correlationId = correlationOf(body, response, command.requestId);

  if (failure) {
    const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
    throw new MfaResetError(
      failure === 'forbidden' && code === 'MFA_FRESH_AUTH_REQUIRED'
        ? 'fresh_mfa_required'
        : failure,
      correlationId
    );
  }
  const revokedSessions = response.status === 200 ? parseSuccess(body, command.target.id) : null;
  if (revokedSessions === null) throw new MfaResetError('unavailable', correlationId);
  return { revokedSessions, correlationId };
}
