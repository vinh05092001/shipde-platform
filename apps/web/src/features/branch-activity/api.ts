import { sessionFetch as fetch } from '@/lib/session-transport';
import type { BranchActivityItem, BranchActivityState } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** Page size of the history (A1 default 25, maximum 100). */
export const ACTIVITY_PAGE_SIZE = 25;

export type ActivityFailureKind =
  | 'session'
  | 'forbidden'
  | 'not_found'
  /** 400: the continuation or page size was refused, so history restarts at the first page. */
  | 'invalid_page'
  /** No usable answer: network, 5xx, unexpected status or a malformed envelope. */
  | 'unavailable';

const KIND_BY_STATUS: Record<number, ActivityFailureKind> = {
  400: 'invalid_page',
  401: 'session',
  403: 'forbidden',
  404: 'not_found',
};

export class BranchActivityError extends Error {
  /** For access failures: the same failure once the error body's correlation ID is read. */
  details?: Promise<BranchActivityError>;

  constructor(
    readonly kind: ActivityFailureKind,
    readonly correlationId: string | null = null
  ) {
    super(kind);
    this.name = 'BranchActivityError';
  }
}

export interface ActivityPage {
  items: BranchActivityItem[];
  nextCursor: string | null;
  correlationId: string;
}

const ACTIONS = new Set<unknown>([
  'BRANCH_CREATED',
  'BRANCH_UPDATED',
  'BRANCH_ACTIVATED',
  'BRANCH_DEACTIVATED',
]);
const CHANGES = new Set<unknown>([
  'created',
  'recorded',
  'partial',
  'protected',
  'unavailable',
  'unchanged',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nullableString = (value: unknown) => value === null || typeof value === 'string';
/** The object has exactly these keys: the A1 schemas are closed (additionalProperties: false). */
const hasKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
/** RFC 3339 date-time with a time and an offset; a date alone is not a recorded event time. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const ITEM_KEYS = [
  'id',
  'action',
  'actor_id',
  'occurred_at',
  'correlation_id',
  'before',
  'after',
  'change',
  'protected_changes',
] as const;

function isState(value: unknown): value is BranchActivityState | null {
  if (value === null) return true;
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length > 0 &&
    keys.every((key) => key === 'status' || key === 'is_default') &&
    (!Object.hasOwn(value, 'status') || value.status === 'ACTIVE' || value.status === 'INACTIVE') &&
    (!Object.hasOwn(value, 'is_default') || typeof value.is_default === 'boolean')
  );
}

function isItem(value: unknown): value is BranchActivityItem {
  return (
    isRecord(value) &&
    hasKeys(value, ITEM_KEYS) &&
    typeof value.id === 'string' &&
    UUID.test(value.id) &&
    ACTIONS.has(value.action) &&
    (value.actor_id === null ||
      (typeof value.actor_id === 'string' && UUID.test(value.actor_id))) &&
    typeof value.occurred_at === 'string' &&
    DATE_TIME.test(value.occurred_at) &&
    !Number.isNaN(Date.parse(value.occurred_at)) &&
    nullableString(value.correlation_id) &&
    isState(value.before) &&
    isState(value.after) &&
    CHANGES.has(value.change) &&
    typeof value.protected_changes === 'boolean'
  );
}

function parsePage(body: unknown): ActivityPage | null {
  if (!isRecord(body) || !hasKeys(body, ['success', 'data', 'meta']) || body.success !== true) {
    return null;
  }
  const { data, meta } = body;
  if (!isRecord(data) || !hasKeys(data, ['items', 'next_cursor'])) return null;
  if (!isRecord(meta) || !hasKeys(meta, ['correlation_id'])) return null;
  if (!Array.isArray(data.items) || !data.items.every(isItem)) return null;
  if (!nullableString(data.next_cursor) || typeof meta.correlation_id !== 'string') return null;
  return {
    items: data.items,
    nextCursor: (data.next_cursor as string | null) || null,
    correlationId: meta.correlation_id,
  };
}

function metaCorrelation(body: unknown): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  return typeof meta?.correlation_id === 'string' ? meta.correlation_id : null;
}

/** How long an error body may take before the screen keeps the header correlation only. */
const ERROR_BODY_MS = 2000;

async function errorCorrelation(response: Response, abort: AbortController) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((done) => {
    timer = setTimeout(() => {
      abort.abort();
      done(null);
    }, ERROR_BODY_MS);
  });
  const body = response.json().then(metaCorrelation, () => null);
  try {
    return await Promise.race([body, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The session token stored for this origin now (another tab may have replaced it). */
export function storedSessionToken(): string | null {
  try {
    return typeof window === 'undefined' ? null : localStorage.getItem('shipde_session_ref');
  } catch {
    return null;
  }
}

/**
 * Read one page of a branch's recorded history. Server text is never passed to the screen.
 * A 401, 403 or 404 rejects as soon as the status arrives, without waiting for the body; its
 * `details` then resolves to the same failure with the body's correlation ID when one arrives.
 */
export async function fetchBranchActivity(
  token: string,
  branchId: string,
  cursor: string | null,
  signal?: AbortSignal
): Promise<ActivityPage> {
  const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE) });
  if (cursor) params.set('cursor', cursor);
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}/api/v1/branches/${encodeURIComponent(branchId)}/activity?${params}`,
      { cache: 'no-store', signal: abort.signal, headers: { Authorization: `Bearer ${token}` } }
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new BranchActivityError('unavailable');
  }
  const headerCorrelation = response.headers.get('x-correlation-id');
  if (!response.ok) {
    const kind = KIND_BY_STATUS[response.status] ?? 'unavailable';
    const details = errorCorrelation(response, abort).then(
      (id) => new BranchActivityError(kind, id ?? headerCorrelation)
    );
    if (kind === 'session' || kind === 'forbidden' || kind === 'not_found') {
      throw Object.assign(new BranchActivityError(kind, headerCorrelation), { details });
    }
    throw await details;
  }
  const body: unknown = await response.json().catch(() => null);
  const page = parsePage(body);
  if (!page)
    throw new BranchActivityError('unavailable', metaCorrelation(body) ?? headerCorrelation);
  return page;
}
