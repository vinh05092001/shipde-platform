import { sessionFetch as fetch } from '@/lib/session-transport';
/** FEAT-ADM-07: the admin security endpoints of one shop. Types mirror ShopSecurityResponse. */
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const REASONS = [
  { value: 'SHOP_REQUEST', label: 'Shop yêu cầu' },
  { value: 'SECURITY_INCIDENT', label: 'Sự cố bảo mật' },
  { value: 'ACCOUNT_RECOVERY', label: 'Khôi phục tài khoản' },
  { value: 'PLATFORM_REVIEW', label: 'Rà soát của nền tảng' },
] as const;
export type Reason = (typeof REASONS)[number]['value'];
export const NOTE_MAX = 500;

export interface SecurityUser {
  user_id: string;
  full_name: string;
  role: string;
  status: string;
  mfa_active: boolean;
  mfa_enrollment_required: boolean;
  active_sessions: number;
}

export interface SecurityState {
  merchant_id: string;
  shop_name: string;
  require_mfa_all_staff: boolean;
  version: number;
  users_truncated: boolean;
  users: SecurityUser[];
  outcome?: {
    changed?: boolean;
    revoked_sessions_count?: number;
    factors_reset_count?: number;
  };
}

export type Command =
  | { kind: 'settings'; require_mfa_all_staff: boolean }
  | { kind: 'revoke-shop' }
  | { kind: 'revoke-user'; user_id: string }
  | { kind: 'mfa-reset'; user_id: string };

export type Failure =
  | 'unauthenticated'
  | 'forbidden'
  | 'mfa_required'
  | 'not_found'
  | 'rejected'
  | 'conflict'
  | 'unavailable';

/** Carries only a kind; server text is never shown. */
export class SecurityError extends Error {
  constructor(readonly kind: Failure) {
    super(kind);
    this.name = 'SecurityError';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function isUser(v: unknown): v is SecurityUser {
  return (
    isRecord(v) &&
    typeof v.user_id === 'string' &&
    typeof v.full_name === 'string' &&
    typeof v.role === 'string' &&
    typeof v.status === 'string' &&
    typeof v.mfa_active === 'boolean' &&
    typeof v.mfa_enrollment_required === 'boolean' &&
    Number.isSafeInteger(v.active_sessions)
  );
}

export function isState(v: unknown, id: string): v is SecurityState {
  return (
    isRecord(v) &&
    v.merchant_id === id &&
    typeof v.shop_name === 'string' &&
    typeof v.require_mfa_all_staff === 'boolean' &&
    Number.isSafeInteger(v.version) &&
    (v.version as number) >= 0 &&
    typeof v.users_truncated === 'boolean' &&
    Array.isArray(v.users) &&
    v.users.every(isUser)
  );
}

function route(id: string, command?: Command): { path: string; method: string } {
  const shop = `/api/v1/admin/shops/${encodeURIComponent(id)}`;
  if (!command) return { path: `${shop}/security`, method: 'GET' };
  switch (command.kind) {
    case 'settings':
      return { path: `${shop}/security`, method: 'PUT' };
    case 'revoke-shop':
    case 'revoke-user':
      return { path: `${shop}/sessions/revoke`, method: 'POST' };
    case 'mfa-reset':
      return {
        path: `${shop}/users/${encodeURIComponent(command.user_id)}/mfa-reset`,
        method: 'POST',
      };
  }
}

function body(command: Command, version: number, reason: Reason, note: string) {
  const control = { expected_version: version, reason, ...(note.trim() && { note: note.trim() }) };
  if (command.kind === 'settings')
    return { ...control, require_mfa_all_staff: command.require_mfa_all_staff };
  if (command.kind === 'revoke-user') return { ...control, user_id: command.user_id };
  return control;
}

export async function callSecurity(
  id: string,
  token: string,
  signal: AbortSignal,
  write?: { command: Command; version: number; reason: Reason; note: string }
): Promise<SecurityState> {
  const { path, method } = route(id, write?.command);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(write && { 'Content-Type': 'application/json' }),
      },
      body: write && JSON.stringify(body(write.command, write.version, write.reason, write.note)),
      signal,
      cache: 'no-store',
    });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new SecurityError('unavailable');
  }
  if (res.status === 401) throw new SecurityError('unauthenticated');
  if (res.status === 403) {
    const code = await res
      .json()
      .then((b: unknown) => (isRecord(b) && isRecord(b.error) ? b.error.code : undefined))
      .catch(() => undefined);
    throw new SecurityError(
      code === 'MFA_FRESH_AUTH_REQUIRED' || code === 'MFA_REQUIRED' ? 'mfa_required' : 'forbidden'
    );
  }
  if (res.status === 404) throw new SecurityError('not_found');
  if (res.status === 409) throw new SecurityError('conflict');
  if (res.status === 400) throw new SecurityError('rejected');
  if (!res.ok) throw new SecurityError('unavailable');
  const data = await res
    .json()
    .then((b: unknown) => (isRecord(b) ? b.data : undefined))
    .catch(() => undefined);
  // A write is done only when the server returns exactly the next version.
  if (!isState(data, id) || (write && data.version !== write.version + 1))
    throw new SecurityError('unavailable');
  if (
    write?.command.kind === 'settings' &&
    data.require_mfa_all_staff !== write.command.require_mfa_all_staff
  )
    throw new SecurityError('unavailable');
  return data;
}
