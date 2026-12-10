import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ExceptionAssignmentInput, ExceptionWorkItem } from '@shipde/contracts';
import {
  CARRIERS,
  DUE_STATES,
  FINISHED,
  SHIPMENT_STATUSES,
  STATUS_GROUPS,
  STATUSES,
  type StatusGroup,
  TYPES,
} from './labels';
import { type RangeKey, matchesFilters, workboxParams } from './filter-query';
import { isTimestamp } from './timestamp';

export { isTimestamp };

export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const PERMISSION = 'shipment:track_exceptions';
export const PAGE_SIZE = 50;

/** Type and status (Slice B) plus the D12 filters the screen offers (Slice B2/B3, D16). */
export interface WorkboxFilters extends Partial<Record<RangeKey, number>> {
  type: '' | ExceptionWorkItem['exception_type'];
  status: '' | ExceptionWorkItem['status'];
  /** A workbox tab other than the default NEEDS_ACTION (D20); never with `status`. */
  status_group?: Exclude<StatusGroup, 'NEEDS_ACTION'>;
  /** Part of a waybill code in the stored form (D21). */
  q?: string;
  carrier_code?: ExceptionWorkItem['carrier_code'];
  /** Lowercase warehouse row UUID (Slice B3, D12). */
  warehouse_id?: string;
  due_state?: ExceptionWorkItem['due_state'];
  /** `UNASSIGNED`, the signed-in user's id, or another operator's UUID (D16/B3). */
  assigned_to?: string;
}

export type FailureKind = 'session' | 'forbidden' | 'validation' | 'unavailable';

/** Fixed Vietnamese text per kind: server messages are never shown. */
const MESSAGES: Record<FailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền theo dõi ngoại lệ giao hàng.',
  validation: 'Bộ lọc không hợp lệ. Hãy xoá bộ lọc rồi tải lại.',
  unavailable: 'Chưa tải được hộp việc ngoại lệ. Dữ liệu không thay đổi.',
};

/**
 * Where a lookup code came from, in D10's precedence order (lowest first): the request's own
 * client fallback, the `x-correlation-id` header, the body's `meta.correlation_id`.
 */
export type LookupSource = 'client' | 'header' | 'body';

/** Carries only a kind and a lookup code; `source` says where the code came from (D10). */
export class WorkboxError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly correlationId: string,
    readonly source: LookupSource = 'client',
    readonly status?: number
  ) {
    super(MESSAGES[kind]);
    this.name = 'WorkboxError';
  }
}

export interface WorkboxPage {
  items: (ExceptionWorkItem & { version?: ExceptionAssignmentInput['version'] })[];
  page: number;
  evaluatedAt: string;
  correlationId: string;
  /** D27: owner display names by lowercase user id (`meta.assignee_names`); may be empty. */
  assigneeNames: Record<string, string>;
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
export const isRecord = (v: unknown): v is Json =>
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

const ITEM_KEYS = (
  'id shipment_id tracking_code carrier_code shipment_status exception_type status cod_amount ' +
  'assigned_to warehouse_id branch_id priority_score deadline_at due_state failed_attempts ' +
  'created_at'
).split(' ');

/** D3, D20: the row's state belongs to the asked state, tab, or the open default. */
function inState(status: ExceptionWorkItem['status'], filters: WorkboxFilters): boolean {
  if (filters.status !== '') return status === filters.status;
  if (filters.status_group === 'ALL') return true;
  const states = filters.status_group ? STATUS_GROUPS[filters.status_group].states : null;
  return states ? states.includes(status) : !FINISHED.includes(status);
}

/**
 * ExceptionWorkItem exactly as OpenAPI publishes it (D11): closed (`additionalProperties: false`),
 * every key required; uuid and date-time formats, enums, and `cod_amount` and `failed_attempts`
 * (Slice A2, D15) minimum 0 are enforced;
 * plain strings (`tracking_code`, `warehouse_id`, `branch_id`) have no length or pattern rule, so
 * '' is valid. `cod_amount` must also be a safe integer: a larger JSON integer cannot be read back
 * exactly, and money is never shown rounded.
 */
export function isWorkItem(v: unknown): v is ExceptionWorkItem {
  if (!hasExactly(v, ITEM_KEYS)) return false;
  return (
    isUuid(v.id) &&
    isUuid(v.shipment_id) &&
    typeof v.tracking_code === 'string' &&
    oneOf(CARRIERS, v.carrier_code) &&
    oneOf(SHIPMENT_STATUSES, v.shipment_status) &&
    oneOf(TYPES, v.exception_type) &&
    oneOf(STATUSES, v.status) &&
    Number.isSafeInteger(v.cod_amount) &&
    (v.cod_amount as number) >= 0 &&
    (v.assigned_to === null || isUuid(v.assigned_to)) &&
    isNullableString(v.warehouse_id) &&
    isNullableString(v.branch_id) &&
    Number.isInteger(v.priority_score) &&
    isTimestamp(v.deadline_at) &&
    oneOf(DUE_STATES, v.due_state) &&
    Number.isSafeInteger(v.failed_attempts) &&
    (v.failed_attempts as number) >= 0 &&
    isTimestamp(v.created_at)
  );
}

const isCaseVersion = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2147483647;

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
  if (data.length > PAGE_SIZE || !data.every(isWorkItem)) return null;
  if (
    !data.every(
      (item) =>
        (filters.type === '' || item.exception_type === filters.type) &&
        inState(item.status, filters) &&
        matchesFilters(item, filters)
    )
  )
    return null;
  let items: WorkboxPage['items'] = data;
  if (Object.hasOwn(meta, 'case_versions')) {
    const versions = meta.case_versions;
    if (!isRecord(versions)) return null;
    const remaining = new Set(Object.keys(versions));
    if (remaining.size !== data.length) return null;
    items = [];
    for (const row of data) {
      const version = versions[row.id];
      if (!remaining.delete(row.id) || !isCaseVersion(version)) return null;
      items.push({ ...row, version });
    }
  }
  const assigneeNames = decodeNames(meta.assignee_names);
  if (!assigneeNames) return null;
  return {
    items,
    assigneeNames,
    evaluatedAt: meta.evaluated_at,
    correlationId: meta.correlation_id,
  };
}

/**
 * D27: `meta.assignee_names` as published: absent (older producers) is no names; present, it is a
 * map of uuid keys to 1–255 character names, anything else refuses the whole page.
 */
function decodeNames(v: unknown): Record<string, string> | null {
  if (v === undefined) return {};
  if (!isRecord(v)) return null;
  const names: Record<string, string> = {};
  for (const [id, name] of Object.entries(v)) {
    if (!isUuid(id) || typeof name !== 'string' || name.length < 1 || name.length > 255)
      return null;
    names[id.toLowerCase()] = name;
  }
  return names;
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

/**
 * The request's lookup code with its source (D10): the body's `meta.correlation_id`, then the
 * `x-correlation-id` header, then the request's own client fallback. Every error and unavailable
 * state of the workbox gets its code here (review round 6).
 */
export function correlationOf(
  body: unknown,
  response: Response,
  fallback: string = clientRequestId()
): { id: string; source: LookupSource } {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  const fromBody = lookupCode(meta?.correlation_id);
  if (fromBody) return { id: fromBody, source: 'body' };
  const fromHeader = headerCorrelation(response);
  return fromHeader ? { id: fromHeader, source: 'header' } : { id: fallback, source: 'client' };
}

export type OnStatus = (status: number, correlationId: string | null) => void;

/**
 * Never cancels before the status line (D9, D10). `onStatus` runs as soon as it arrives, before
 * the body and whether or not the caller has moved on (`stale` aborted). A 401 or 403 is then
 * read to the end like a current answer (its body names the lookup code); any other answer to a
 * stale request has its body read cancelled.
 */
export async function fetchStatusFirst(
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

/**
 * GET /api/v1/exceptions; `stale` never cancels it before its status line (fetchStatusFirst).
 * `fallback` is this request's own client code, the same one its status line used (D10).
 */
export async function fetchWorkbox(
  token: string,
  filters: WorkboxFilters,
  page: number,
  stale: AbortSignal,
  onStatus: OnStatus,
  fallback: string = clientRequestId()
): Promise<WorkboxPage> {
  const query = workboxParams(filters, page, PAGE_SIZE);
  const { body, lookup } = await readWorkboxResponse(
    fetchStatusFirst(`${API_BASE}/api/v1/exceptions?${query}`, token, stale, onStatus),
    fallback
  );
  const decoded = decodeWorkbox(body, page, filters);
  if (!decoded) throw new WorkboxError('unavailable', lookup.id, lookup.source);
  return { ...decoded, page };
}

async function readWorkboxResponse(
  request: Promise<Response>,
  fallback: string,
  onStatus?: OnStatus
) {
  let response: Response;
  try {
    response = await request;
  } catch {
    throw new WorkboxError('unavailable', fallback);
  }
  onStatus?.(response.status, headerCorrelation(response));
  const body: unknown = await response.json().catch(() => null);
  const lookup = correlationOf(body, response, fallback);
  if (response.status !== 200) {
    const kind = response.ok ? 'unavailable' : kindForStatus(response.status);
    throw new WorkboxError(kind, lookup.id, lookup.source, response.status);
  }
  return { body, lookup };
}

export async function findWorkboxCase(
  token: string,
  caseId: string,
  signal: AbortSignal,
  onStatus: OnStatus
): Promise<ExceptionWorkItem & { version: number }> {
  const { body, lookup } = await readWorkboxResponse(
    fetch(`${API_BASE}/api/v1/exceptions/${encodeURIComponent(caseId)}`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    }),
    clientRequestId(),
    onStatus
  );
  if (
    !isRecord(body) ||
    !isWorkItem(body.data) ||
    body.data.id.toLowerCase() !== caseId.toLowerCase() ||
    !isRecord(body.meta) ||
    typeof body.meta.correlation_id !== 'string' ||
    !isTimestamp(body.meta.evaluated_at) ||
    !isCaseVersion(body.meta.version)
  )
    throw new WorkboxError('unavailable', lookup.id, lookup.source);
  return { ...body.data, version: body.meta.version };
}
