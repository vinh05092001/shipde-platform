import type { AuditLogItem } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** Entries per page (A1 default 25, maximum 100). */
export const AUDIT_PAGE_SIZE = 25;

/** Applied filters; null means "any". Shapes mirror the A1 query validation (D4). */
export interface AuditFilters {
  entityType: string | null;
  action: string | null;
}

export type AuditFailureKind =
  | 'session'
  | 'forbidden'
  /** 400 on a continuation: the cursor was refused, so the list restarts at the first page. */
  | 'invalid_page'
  | 'invalid_filter'
  /** No usable answer: network, 5xx, unexpected status or an off-contract body. */
  | 'unavailable';

export class AuditLogError extends Error {
  constructor(
    readonly kind: AuditFailureKind,
    readonly correlationId: string | null = null
  ) {
    super(kind);
    this.name = 'AuditLogError';
  }
}

/** A2 masked value: a state name, a flag, a UUID or null, or a list of scopes or permission codes. */
export type AuditChangeValue = string | boolean | null | string[];
/** A2 `AuditChangeSnapshot`: allowlisted field name to recorded value, at least one field. */
export type AuditChangeSnapshot = Record<string, AuditChangeValue>;
export interface AuditChanges {
  before: AuditChangeSnapshot | null;
  after: AuditChangeSnapshot | null;
  protected_changes: boolean;
}
/**
 * One event as decoded: the A1 item, or the A2 item that adds all three change fields. Declared
 * locally so the screen accepts both contract versions while A2 rolls out.
 */
export type AuditEntry = Pick<
  AuditLogItem,
  'id' | 'occurred_at' | 'action' | 'entity_type' | 'entity_id' | 'actor_user_id'
> &
  Partial<AuditChanges>;

export interface AuditPage {
  items: AuditEntry[];
  nextCursor: string | null;
  correlationId: string;
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Closed schemas (additionalProperties: false): exactly these keys, nothing more. */
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
export const ENTITY_TYPE = {
  shape: /^[A-Za-z][A-Za-z0-9_]*(?:\/[A-Za-z][A-Za-z0-9_]*)*$/,
  max: 64,
};
export const ACTION = { shape: /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/, max: 128 };
const ITEM_KEYS = ['id', 'occurred_at', 'action', 'entity_type', 'entity_id', 'actor_user_id'];
const A2_ITEM_KEYS = [...ITEM_KEYS, 'before', 'after', 'protected_changes'];
/** AuditChangeSnapshot array values hold at most 100 entries (A2 OpenAPI). */
const MAX_CHANGE_ITEMS = 100;

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const fits = (v: unknown, rule: { shape: RegExp; max: number }): v is string =>
  typeof v === 'string' && v.length <= rule.max && rule.shape.test(v);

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

/** A filter value the API accepts, or false. Blank means "no filter". */
export function validFilter(value: string, field: 'entity_type' | 'action'): boolean {
  return fits(value, field === 'entity_type' ? ENTITY_TYPE : ACTION);
}

const isChangeValue = (v: unknown): v is AuditChangeValue =>
  typeof v === 'string' ||
  typeof v === 'boolean' ||
  v === null ||
  (Array.isArray(v) &&
    v.length <= MAX_CHANGE_ITEMS &&
    v.every((entry) => typeof entry === 'string'));

/** `AuditChangeSnapshot | null`: an object with at least one field of an allowed value type. */
const isSnapshot = (v: unknown): v is AuditChangeSnapshot | null =>
  v === null || (isRecord(v) && Object.keys(v).length > 0 && Object.values(v).every(isChangeValue));

/** Which closed item shape `v` matches, if any: A1, or A2 with all three change fields. */
function itemShape(v: unknown): 'a1' | 'a2' | null {
  if (hasExactly(v, ITEM_KEYS)) return hasItemFields(v) ? 'a1' : null;
  if (!hasExactly(v, A2_ITEM_KEYS) || !hasItemFields(v)) return null;
  return isSnapshot(v.before) && isSnapshot(v.after) && typeof v.protected_changes === 'boolean'
    ? 'a2'
    : null;
}

function hasItemFields(v: Json): boolean {
  return (
    isUuid(v.id) &&
    isDateTime(v.occurred_at) &&
    fits(v.action, ACTION) &&
    fits(v.entity_type, ENTITY_TYPE) &&
    (v.entity_id === null || isUuid(v.entity_id)) &&
    (v.actor_user_id === null || isUuid(v.actor_user_id))
  );
}

/**
 * Decodes a 200 against the closed AuditLogListResponse, A1 or A2 (one shape for every item of the
 * answer); anything else is null.
 */
export function decodePage(body: unknown): AuditPage | null {
  if (!hasExactly(body, ['success', 'data', 'meta']) || body.success !== true) return null;
  const { data, meta } = body;
  if (!hasExactly(data, ['items', 'next_cursor']) || !hasExactly(meta, ['correlation_id']))
    return null;
  if (typeof meta.correlation_id !== 'string' || !SAFE_ID.test(meta.correlation_id)) return null;
  if (!Array.isArray(data.items)) return null;
  const shapes = new Set(data.items.map(itemShape));
  if (shapes.has(null) || shapes.size > 1) return null;
  const next = data.next_cursor;
  if (next !== null && (typeof next !== 'string' || !next.length || next.length > 512)) return null;
  // An empty or final page never continues; a full page may.
  if (next !== null && data.items.length === 0) return null;
  return {
    items: data.items as AuditEntry[],
    nextCursor: next,
    correlationId: meta.correlation_id,
  };
}

function correlationOf(response: Response, body: unknown): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string' && SAFE_ID.test(meta.correlation_id))
    return meta.correlation_id;
  const header = response.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

export function auditQuery(filters: AuditFilters, cursor: string | null): URLSearchParams {
  const params = new URLSearchParams({ limit: String(AUDIT_PAGE_SIZE) });
  if (filters.entityType) params.set('entity_type', filters.entityType);
  if (filters.action) params.set('action', filters.action);
  if (cursor) params.set('cursor', cursor);
  return params;
}

/**
 * Read one page of the shop's audit log. The status line decides the outcome: `onLock` runs for a
 * 401 or 403 as soon as it arrives, before any body is read, even if the caller has moved on.
 */
export async function fetchAuditLogs(
  token: string,
  filters: AuditFilters,
  cursor: string | null,
  onLock: (error: AuditLogError) => void,
  signal?: AbortSignal
): Promise<AuditPage> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/audit-logs?${auditQuery(filters, cursor)}`, {
      cache: 'no-store',
      signal,
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new AuditLogError('unavailable');
  }
  if (response.status === 401 || response.status === 403) {
    const kind = response.status === 401 ? 'session' : 'forbidden';
    const header = response.headers.get('x-correlation-id');
    const locked = new AuditLogError(kind, header && SAFE_ID.test(header) ? header : null);
    onLock(locked);
    throw locked;
  }
  const body: unknown = await response.json().catch(() => null);
  const correlationId = correlationOf(response, body);
  if (response.status === 200) {
    const page = decodePage(body);
    if (page) return page;
  }
  if (response.status === 400) {
    if (cursor) throw new AuditLogError('invalid_page', correlationId);
    throw new AuditLogError('invalid_filter', correlationId);
  }
  throw new AuditLogError('unavailable', correlationId);
}
