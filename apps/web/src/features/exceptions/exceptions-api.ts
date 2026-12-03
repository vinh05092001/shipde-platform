import type { ExceptionWorkItem } from '@shipde/contracts';
import {
  resolveRolePermissions,
  type RoleConfiguration,
  type ShellProfile,
} from '@/components/shell/navigation';
import { CARRIERS, DUE_STATES, FINISHED, SHIPMENT_STATUSES, STATUSES, TYPES } from './labels';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const PERMISSION = 'shipment:track_exceptions';
export const PAGE_SIZE = 50;

export interface WorkboxFilters {
  type: '' | ExceptionWorkItem['exception_type'];
  status: '' | ExceptionWorkItem['status'];
}

export type FailureKind = 'session' | 'forbidden' | 'validation' | 'unavailable';

/** Fixed Vietnamese text per kind: server messages are never shown. */
const MESSAGES: Record<FailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền theo dõi ngoại lệ giao hàng.',
  validation: 'Bộ lọc không hợp lệ. Hãy xoá bộ lọc rồi tải lại.',
  unavailable: 'Chưa tải được hộp việc ngoại lệ. Dữ liệu không thay đổi.',
};

/** Carries only a kind and a lookup code; `server` says the code came from the server. */
export class WorkboxError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly correlationId: string,
    readonly server = false
  ) {
    super(MESSAGES[kind]);
    this.name = 'WorkboxError';
  }
}

export interface WorkboxPage {
  items: ExceptionWorkItem[];
  page: number;
  evaluatedAt: string;
  correlationId: string;
}

/** A v4 UUID for support when neither body nor header carries one (randomUUID needs HTTPS). */
export function clientRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasKeys = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && keys.every((k) => Object.hasOwn(v, k));
/** For closed schemas (`additionalProperties: false`): the required keys and nothing else. */
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  hasKeys(v, keys) && Object.keys(v).length === keys.length;
const oneOf = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
/**
 * A lookup code the server sent. Meta.correlation_id and the x-correlation-id header are plain
 * strings in OpenAPI (no pattern or length); only a blank one is treated as missing, since it
 * names nothing to look up. React renders it as text.
 */
const lookupCode = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v : null;
/** `type: [string, 'null']` with no length or pattern: any string, the empty one included. */
const isNullableString = (v: unknown) => v === null || typeof v === 'string';

/** RFC 3339 date-time with a real calendar day and second below 60 (Date.parse accepts Feb 30). */
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
export function isTimestamp(v: unknown): v is string {
  const match = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

const ITEM_KEYS = (
  'id shipment_id tracking_code carrier_code shipment_status exception_type status cod_amount ' +
  'assigned_to warehouse_id branch_id priority_score deadline_at due_state created_at'
).split(' ');

/**
 * ExceptionWorkItem exactly as OpenAPI publishes it (D11): closed (`additionalProperties: false`),
 * every key required; uuid and date-time formats, enums and `cod_amount` minimum 0 are enforced;
 * plain strings (`tracking_code`, `warehouse_id`, `branch_id`) have no length or pattern rule, so
 * '' is valid. `cod_amount` must also be a safe integer: a larger JSON integer cannot be read back
 * exactly, and money is never shown rounded. The filter checks only test that the answer belongs
 * to the query that was sent (the API leaves finished cases out of the unfiltered list, D3).
 */
export function isWorkItem(v: unknown, filters: WorkboxFilters): v is ExceptionWorkItem {
  if (!hasExactly(v, ITEM_KEYS)) return false;
  return (
    isUuid(v.id) &&
    isUuid(v.shipment_id) &&
    typeof v.tracking_code === 'string' &&
    oneOf(CARRIERS, v.carrier_code) &&
    oneOf(SHIPMENT_STATUSES, v.shipment_status) &&
    oneOf(TYPES, v.exception_type) &&
    (filters.type === '' || v.exception_type === filters.type) &&
    oneOf(STATUSES, v.status) &&
    (filters.status === ''
      ? !FINISHED.includes(v.status as string)
      : v.status === filters.status) &&
    Number.isSafeInteger(v.cod_amount) &&
    (v.cod_amount as number) >= 0 &&
    (v.assigned_to === null || isUuid(v.assigned_to)) &&
    isNullableString(v.warehouse_id) &&
    isNullableString(v.branch_id) &&
    Number.isInteger(v.priority_score) &&
    isTimestamp(v.deadline_at) &&
    oneOf(DUE_STATES, v.due_state) &&
    isTimestamp(v.created_at)
  );
}

/**
 * Decode of ExceptionWorkboxResponse for the page and filters that were asked for. The envelope and
 * `meta` are open in OpenAPI (no `additionalProperties: false`), so extra keys are allowed;
 * `meta.correlation_id` is any string. `page` and `page_size` must echo the request.
 */
export function decodeWorkbox(
  body: unknown,
  page: number,
  filters: WorkboxFilters
): Omit<WorkboxPage, 'page'> | null {
  if (!hasKeys(body, ['data', 'meta']) || !Array.isArray(body.data)) return null;
  const { meta, data } = body;
  if (!hasKeys(meta, ['correlation_id', 'page', 'page_size', 'evaluated_at'])) return null;
  if (typeof meta.correlation_id !== 'string') return null;
  if (meta.page !== page || meta.page_size !== PAGE_SIZE || !isTimestamp(meta.evaluated_at))
    return null;
  if (data.length > PAGE_SIZE || !data.every((item) => isWorkItem(item, filters))) return null;
  return {
    items: data as ExceptionWorkItem[],
    evaluatedAt: meta.evaluated_at,
    correlationId: meta.correlation_id,
  };
}

/** Decided from the status line alone, before the body is read. */
export function kindForStatus(status: number): FailureKind {
  if (status === 401) return 'session';
  if (status === 403) return 'forbidden';
  if (status === 400) return 'validation';
  return 'unavailable';
}

/** The correlation id the status line carries, if any (readable before the body). */
export function headerCorrelation(response: Response): string | null {
  return lookupCode(response.headers.get('x-correlation-id'));
}

/** The server's lookup code (body, then header), or a client fallback marked as such. */
function correlationOf(body: unknown, response: Response): { id: string; server: boolean } {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  const sent = lookupCode(meta?.correlation_id) ?? headerCorrelation(response);
  return sent ? { id: sent, server: true } : { id: clientRequestId(), server: false };
}

type OnStatus = (status: number, correlationId: string | null) => void;

/**
 * Never cancels before the status line (D9, D10). `onStatus` runs as soon as it arrives, before
 * the body and whether or not the caller has moved on (`stale` aborted). A 401 or 403 is then
 * read to the end like a current answer (its body names the lookup code); any other answer to a
 * stale request has its body read cancelled.
 */
async function fetchStatusFirst(
  url: string,
  token: string,
  stale: AbortSignal,
  onStatus: OnStatus
): Promise<Response> {
  const own = new AbortController();
  const response = await fetch(url, {
    cache: 'no-store',
    signal: own.signal,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  onStatus(response.status, headerCorrelation(response));
  if (response.status !== 401 && response.status !== 403) {
    if (stale.aborted) own.abort();
    else stale.addEventListener('abort', () => own.abort(), { once: true });
  }
  return response;
}

/** GET /api/v1/exceptions; `stale` never cancels it before its status line (fetchStatusFirst). */
export async function fetchWorkbox(
  token: string,
  filters: WorkboxFilters,
  page: number,
  stale: AbortSignal,
  onStatus: OnStatus
): Promise<WorkboxPage> {
  const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  if (filters.type) query.set('type', filters.type);
  if (filters.status) query.set('status', filters.status);
  let response: Response;
  try {
    response = await fetchStatusFirst(
      `${API_BASE}/api/v1/exceptions?${query}`,
      token,
      stale,
      onStatus
    );
  } catch {
    throw new WorkboxError('unavailable', clientRequestId());
  }
  const body: unknown = await response.json().catch(() => null);
  const lookup = correlationOf(body, response);
  if (response.status !== 200) {
    const kind = response.ok ? 'unavailable' : kindForStatus(response.status);
    throw new WorkboxError(kind, lookup.id, lookup.server);
  }
  const decoded = decodeWorkbox(body, page, filters);
  if (!decoded) throw new WorkboxError('unavailable', lookup.id, lookup.server);
  return { ...decoded, page };
}

export type Access = 'allowed' | 'forbidden' | 'session' | 'unavailable';

const isRoleList = (list: unknown): list is RoleConfiguration[] =>
  Array.isArray(list) &&
  list.every(
    (role) =>
      isRecord(role) &&
      typeof role.id === 'string' &&
      (role.code === null || typeof role.code === 'string') &&
      typeof role.is_system === 'boolean' &&
      Array.isArray(role.permissions) &&
      role.permissions.every((p: unknown) => isRecord(p) && typeof p.code === 'string')
  );

/**
 * Permissions resolved the way the app shell does: GET /me and /roles, then the role's codes. Each
 * request reports its own status line through `onStatus` and is never cancelled before it
 * (fetchStatusFirst), so a 401 or 403 takes effect even when the check was superseded.
 */
export async function loadAccess(
  token: string,
  stale: AbortSignal,
  onStatus: OnStatus
): Promise<Access> {
  try {
    const [me, roles] = await Promise.all([
      fetchStatusFirst(`${API_BASE}/api/v1/me`, token, stale, onStatus),
      fetchStatusFirst(`${API_BASE}/api/v1/roles`, token, stale, onStatus),
    ]);
    if (me.status === 401 || roles.status === 401) return 'session';
    if (me.status === 403 || roles.status === 403) return 'forbidden';
    if (me.status !== 200 || roles.status !== 200) return 'unavailable';
    const profile: unknown = (await me.json().catch(() => null))?.data;
    const list: unknown = (await roles.json().catch(() => null))?.data?.roles;
    if (!isRecord(profile) || typeof profile.role !== 'string' || !isRoleList(list))
      return 'unavailable';
    const custom = profile.custom_role_id;
    if (custom !== undefined && custom !== null && typeof custom !== 'string') return 'unavailable';
    const granted = resolveRolePermissions(profile as unknown as ShellProfile, list);
    return granted.includes(PERMISSION) ? 'allowed' : 'forbidden';
  } catch {
    return 'unavailable';
  }
}
