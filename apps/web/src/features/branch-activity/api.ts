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

function isState(value: unknown): value is BranchActivityState | null {
  if (value === null) return true;
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length > 0 &&
    keys.every((key) => key === 'status' || key === 'is_default') &&
    (!('status' in value) || value.status === 'ACTIVE' || value.status === 'INACTIVE') &&
    (!('is_default' in value) || typeof value.is_default === 'boolean')
  );
}

function isItem(value: unknown): value is BranchActivityItem {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    ACTIONS.has(value.action) &&
    nullableString(value.actor_id) &&
    typeof value.occurred_at === 'string' &&
    !Number.isNaN(Date.parse(value.occurred_at)) &&
    nullableString(value.correlation_id) &&
    isState(value.before) &&
    isState(value.after) &&
    CHANGES.has(value.change) &&
    typeof value.protected_changes === 'boolean'
  );
}

function correlationOf(body: unknown, response: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  if (typeof meta?.correlation_id === 'string') return meta.correlation_id;
  return response.headers.get('x-correlation-id');
}

/** Read one page of a branch's recorded history. Server text is never passed to the screen. */
export async function fetchBranchActivity(
  token: string,
  branchId: string,
  cursor: string | null,
  signal?: AbortSignal
): Promise<ActivityPage> {
  const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE) });
  if (cursor) params.set('cursor', cursor);
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}/api/v1/branches/${encodeURIComponent(branchId)}/activity?${params}`,
      { cache: 'no-store', signal, headers: { Authorization: `Bearer ${token}` } }
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new BranchActivityError('unavailable');
  }
  const body: unknown = await response.json().catch(() => null);
  const correlationId = correlationOf(body, response);
  if (!response.ok) {
    throw new BranchActivityError(KIND_BY_STATUS[response.status] ?? 'unavailable', correlationId);
  }
  const data = isRecord(body) && body.success === true && isRecord(body.data) ? body.data : null;
  if (
    !data ||
    !Array.isArray(data.items) ||
    !data.items.every(isItem) ||
    !nullableString(data.next_cursor) ||
    typeof correlationId !== 'string'
  ) {
    throw new BranchActivityError('unavailable', correlationId);
  }
  return {
    items: data.items,
    nextCursor: (data.next_cursor as string | null) || null,
    correlationId,
  };
}
