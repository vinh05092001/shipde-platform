import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  SupportAccessGrant,
  SupportAccessGrantInput,
  SupportAccessRequestEvent,
  SupportAccessRequestPage,
} from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type SupportAccessPurpose = SupportAccessGrant['purpose'];
export type SupportAccessScope = SupportAccessGrant['scope'];

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const SUPPORT_ACCESS_GRANTS_PATH = '/api/v1/support/access-grants';
export const SUPPORT_ACCESS_REVOKE_PATH = '/api/v1/support/access-grants/revoke-active';

export const SUPPORT_PURPOSES: readonly SupportAccessPurpose[] = [
  'SUPPORT_REQUEST',
  'ONBOARDING',
  'DATA_CORRECTION',
  'CARRIER_CONNECTION',
] as const;

export const MIN_DURATION_HOURS = 1;
export const MAX_DURATION_HOURS = 72;

export type SupportAccessFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'already-active'
  | 'no-active-grant'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class SupportAccessError extends Error {
  readonly kind: SupportAccessFailureKind;
  readonly correlationId: string | null;

  constructor(kind: SupportAccessFailureKind, correlationId: string | null) {
    super(supportAccessErrorMessage(kind));
    this.name = 'SupportAccessError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function supportAccessErrorMessage(kind: SupportAccessFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Chỉ Chủ cửa hàng (có quyền cấu hình cửa hàng) mới được cấp hoặc thu hồi quyền truy cập hỗ trợ.';
    case 'already-active':
      return 'Cửa hàng đang có một quyền truy cập hỗ trợ còn hiệu lực. Hãy thu hồi quyền hiện tại trước khi cấp quyền mới.';
    case 'no-active-grant':
      return 'Hiện không có quyền truy cập hỗ trợ nào đang hoạt động để thu hồi.';
    case 'validation':
      return 'Mục đích hoặc thời lượng cấp quyền không hợp lệ (chỉ chấp nhận số nguyên từ 1 đến 72 giờ).';
    case 'unavailable':
      return 'Máy chủ tạm thời bận. Vui lòng thử lại sau.';
    case 'invalid':
      return 'Phản hồi từ máy chủ không đúng định dạng.';
  }
}

const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP_RE.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

const PURPOSE_SET = new Set<string>(SUPPORT_PURPOSES);
const STATUS_SET = new Set<string>(['ACTIVE', 'EXPIRED', 'REVOKED']);
/** FEAT-SEC-02 D9: READ_ONLY unless the owner explicitly allows writes. */
export const SUPPORT_SCOPES: readonly SupportAccessScope[] = ['READ_ONLY', 'READ_WRITE'] as const;
const SCOPE_SET = new Set<string>(SUPPORT_SCOPES);
const GRANT_KEYS = [
  'id',
  'purpose',
  'scope',
  'status',
  'granted_by',
  'granted_at',
  'expires_at',
  'revoked_by',
  'revoked_at',
];

export function parseDurationHours(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < MIN_DURATION_HOURS || num > MAX_DURATION_HOURS) {
    return null;
  }
  return num;
}

export function decodeSupportAccessGrant(raw: unknown): SupportAccessGrant | null {
  if (!isObject(raw) || !closed(raw, GRANT_KEYS)) return null;
  if (!isUuid(raw.id) || !isUuid(raw.granted_by)) return null;
  if (typeof raw.purpose !== 'string' || !PURPOSE_SET.has(raw.purpose)) return null;
  if (typeof raw.scope !== 'string' || !SCOPE_SET.has(raw.scope)) return null;
  if (typeof raw.status !== 'string' || !STATUS_SET.has(raw.status)) return null;
  if (!isTimestamp(raw.granted_at) || !isTimestamp(raw.expires_at)) return null;

  const revokedBy =
    raw.revoked_by === null ? null : isUuid(raw.revoked_by) ? raw.revoked_by : undefined;
  const revokedAt =
    raw.revoked_at === null ? null : isTimestamp(raw.revoked_at) ? raw.revoked_at : undefined;
  if (revokedBy === undefined || revokedAt === undefined) return null;

  if ((revokedBy === null) !== (revokedAt === null)) return null;
  if (raw.status === 'REVOKED' && revokedAt === null) return null;
  if (raw.status !== 'REVOKED' && revokedAt !== null) return null;

  return {
    id: raw.id as string,
    purpose: raw.purpose as SupportAccessPurpose,
    scope: raw.scope as SupportAccessScope,
    status: raw.status as SupportAccessGrant['status'],
    granted_by: raw.granted_by as string,
    granted_at: raw.granted_at,
    expires_at: raw.expires_at,
    revoked_by: revokedBy as string | null,
    revoked_at: revokedAt,
  };
}

const readCorrelationId = (body: unknown): string | null =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export interface SupportAccessResult {
  grant: SupportAccessGrant;
  correlationId: string | null;
}

export async function grantSupportAccess(
  token: string,
  input: SupportAccessGrantInput,
  signal: AbortSignal
): Promise<SupportAccessResult> {
  if (storedSessionToken() !== token) {
    throw new SupportAccessError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${SUPPORT_ACCESS_GRANTS_PATH}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Correlation-Id': reqId,
      },
      body: JSON.stringify({
        purpose: input.purpose,
        duration_hours: input.duration_hours,
        scope: input.scope ?? 'READ_ONLY',
      }),
    });
  } catch {
    throw new SupportAccessError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new SupportAccessError('session', correlationId);
  if (response.status === 403) throw new SupportAccessError('forbidden', correlationId);
  if (response.status === 409) throw new SupportAccessError('already-active', correlationId);
  if (response.status === 400 || response.status === 413) {
    throw new SupportAccessError('validation', correlationId);
  }
  if (response.status !== 201) throw new SupportAccessError('unavailable', correlationId);

  const grant = isObject(body) ? decodeSupportAccessGrant(body.data) : null;
  if (!grant) throw new SupportAccessError('invalid', correlationId);

  return { grant, correlationId };
}

export async function revokeActiveSupportAccess(
  token: string,
  signal: AbortSignal
): Promise<SupportAccessResult> {
  if (storedSessionToken() !== token) {
    throw new SupportAccessError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    // D7: revoke-active strictly forbids a request body.
    response = await fetch(`${API_BASE}${SUPPORT_ACCESS_REVOKE_PATH}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Correlation-Id': reqId,
      },
    });
  } catch {
    throw new SupportAccessError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new SupportAccessError('session', correlationId);
  if (response.status === 403) throw new SupportAccessError('forbidden', correlationId);
  if (response.status === 409) throw new SupportAccessError('no-active-grant', correlationId);
  if (response.status === 400) throw new SupportAccessError('validation', correlationId);
  if (response.status !== 200) throw new SupportAccessError('unavailable', correlationId);

  const grant = isObject(body) ? decodeSupportAccessGrant(body.data) : null;
  if (!grant) throw new SupportAccessError('invalid', correlationId);

  return { grant, correlationId };
}

/** FEAT-SEC-02 D11: the requests Ship Dễ support made under this shop's grants. */
export const SUPPORT_ACCESS_REQUESTS_PATH = '/api/v1/support/access-grants/requests';

export type SupportRequestEvent = SupportAccessRequestEvent;
export type SupportRequestPage = SupportAccessRequestPage;

const METHOD_SET = new Set<string>(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const OUTCOME_SET = new Set<string>(['ADMITTED', 'DENIED_READ_ONLY']);
const ROUTE_RE = /^\/[A-Za-z0-9/:_.-]{0,199}$/;
const EVENT_KEYS = [
  'id',
  'support_grant_id',
  'method',
  'route_template',
  'scope',
  'outcome',
  'actor_id',
  'occurred_at',
];

const nullable = <T>(value: unknown, ok: (v: unknown) => boolean): T | null | undefined =>
  value === null ? null : ok(value) ? (value as T) : undefined;

/** Closed schema: every field is a known value or null; anything else rejects the event. */
export function decodeSupportRequestEvent(raw: unknown): SupportRequestEvent | null {
  if (!isObject(raw) || !closed(raw, EVENT_KEYS)) return null;
  if (!isUuid(raw.id) || !isTimestamp(raw.occurred_at)) return null;
  const grant = nullable<string>(raw.support_grant_id, isUuid);
  const actor = nullable<string>(raw.actor_id, isUuid);
  const method = nullable<string>(raw.method, (v) => typeof v === 'string' && METHOD_SET.has(v));
  const route = nullable<string>(
    raw.route_template,
    (v) => typeof v === 'string' && ROUTE_RE.test(v)
  );
  const scope = nullable<string>(raw.scope, (v) => typeof v === 'string' && SCOPE_SET.has(v));
  const outcome = nullable<string>(raw.outcome, (v) => typeof v === 'string' && OUTCOME_SET.has(v));
  if ([grant, actor, method, route, scope, outcome].includes(undefined)) return null;
  return {
    id: raw.id as string,
    support_grant_id: grant as string | null,
    method: method as SupportRequestEvent['method'],
    route_template: route as string | null,
    scope: scope as SupportRequestEvent['scope'],
    outcome: outcome as SupportRequestEvent['outcome'],
    actor_id: actor as string | null,
    occurred_at: raw.occurred_at as string,
  };
}

export function decodeSupportRequestPage(raw: unknown): SupportRequestPage | null {
  if (!isObject(raw) || !closed(raw, ['items', 'page', 'page_size', 'has_more'])) return null;
  if (!Array.isArray(raw.items) || typeof raw.has_more !== 'boolean') return null;
  if (!Number.isSafeInteger(raw.page) || (raw.page as number) < 1) return null;
  if (!Number.isSafeInteger(raw.page_size) || (raw.page_size as number) < 1) return null;
  const items: SupportRequestEvent[] = [];
  for (const item of raw.items) {
    const event = decodeSupportRequestEvent(item);
    if (!event) return null;
    items.push(event);
  }
  return {
    items,
    page: raw.page as number,
    page_size: raw.page_size as number,
    has_more: raw.has_more,
  };
}

export async function listSupportAccessRequests(
  token: string,
  page: number,
  signal: AbortSignal
): Promise<{ page: SupportRequestPage; correlationId: string | null }> {
  if (storedSessionToken() !== token) {
    throw new SupportAccessError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}${SUPPORT_ACCESS_REQUESTS_PATH}?page=${encodeURIComponent(String(page))}`,
      {
        method: 'GET',
        cache: 'no-store',
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'X-Correlation-Id': reqId,
        },
      }
    );
  } catch {
    throw new SupportAccessError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new SupportAccessError('session', correlationId);
  if (response.status === 403) throw new SupportAccessError('forbidden', correlationId);
  if (response.status !== 200) throw new SupportAccessError('unavailable', correlationId);

  const decoded = isObject(body) ? decodeSupportRequestPage(body.data) : null;
  if (!decoded) throw new SupportAccessError('invalid', correlationId);
  return { page: decoded, correlationId };
}
