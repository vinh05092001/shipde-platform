import { sessionFetch as fetch } from '@/lib/session-transport';
import type { OutboxEventSummary } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const OUTBOX_STATUSES = ['FAILED', 'PENDING', 'PROCESSING'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];
export type OutboxCounts = Record<OutboxStatus, number>;
/** The A1 default page size; the screen always asks for it explicitly. */
export const OUTBOX_PAGE_SIZE = 50;

export type OutboxFailureKind = 'session' | 'forbidden' | 'validation' | 'unavailable';

/** Fixed Vietnamese text per kind: server messages are never shown. */
const MESSAGES: Record<OutboxFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  forbidden:
    'Chỉ quản trị viên Ship Dễ đang hoạt động, không thuộc cửa hàng nào, mới xem được hàng đợi xử lý nền.',
  validation: 'Máy chủ không nhận bộ lọc này. Hãy quay về danh sách mặc định.',
  unavailable: 'Chưa tải được hàng đợi. Không có sự kiện nào bị thay đổi.',
};

export class OutboxApiError extends Error {
  constructor(
    readonly kind: OutboxFailureKind,
    readonly correlationId: string | null = null
  ) {
    super(MESSAGES[kind]);
    this.name = 'OutboxApiError';
  }
}

export interface OutboxPage {
  items: OutboxEventSummary[];
  status: OutboxStatus;
  page: number;
  total: number;
  counts: OutboxCounts;
  correlationId: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** The object has exactly these keys (closed schema): extra or missing keys are off-contract. */
const hasKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
/** RFC 3339 date-time: seconds below 60, any fraction, `Z` or a ±hh:mm offset. */
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

/**
 * A real calendar day: 2026-02-30 fails because the date would roll into March. The year is set
 * with setUTCFullYear because Date.UTC maps years 0-99 to 1900-1999.
 */
export function isDateTime(v: unknown): v is string {
  const m = typeof v === 'string' ? DATE_TIME.exec(v) : null;
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

const ITEM_KEYS = [
  'id',
  'event_type',
  'status',
  'attempts',
  'version',
  'has_error',
  'correlation_id',
  'created_at',
  'scheduled_at',
] as const;
const META_KEYS = ['correlation_id', 'status', 'page', 'page_size', 'total', 'counts'] as const;
/** D4: the API returns `event_type` only when it is a plain name (its own pattern), else null. */
const EVENT_TYPE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function isItem(v: unknown, status: OutboxStatus): v is OutboxEventSummary {
  return (
    isRecord(v) &&
    hasKeys(v, ITEM_KEYS) &&
    isUuid(v.id) &&
    (v.event_type === null ||
      (typeof v.event_type === 'string' && EVENT_TYPE.test(v.event_type))) &&
    v.status === status &&
    isCount(v.attempts) &&
    isCount(v.version) &&
    typeof v.has_error === 'boolean' &&
    (v.correlation_id === null || isUuid(v.correlation_id)) &&
    isDateTime(v.created_at) &&
    isDateTime(v.scheduled_at)
  );
}

/** A required, printable correlation ID of sane length. */
const isCorrelation = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 128 && /^[\x21-\x7e]+$/.test(v);

/** Strict decode of OutboxEventListResponse for the page that was asked for; null otherwise. */
export function decodeOutboxPage(
  body: unknown,
  status: OutboxStatus,
  page: number
): OutboxPage | null {
  if (!isRecord(body) || !hasKeys(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isRecord(meta) || !hasKeys(meta, META_KEYS) || !Array.isArray(data)) return null;
  const counts = meta.counts;
  if (!isRecord(counts) || !hasKeys(counts, OUTBOX_STATUSES)) return null;
  if (!OUTBOX_STATUSES.every((s) => isCount(counts[s]))) return null;
  if (!isCorrelation(meta.correlation_id) || meta.status !== status || meta.page !== page)
    return null;
  if (meta.page_size !== OUTBOX_PAGE_SIZE || !isCount(meta.total)) return null;
  if (meta.total !== counts[status]) return null;
  // D2: counts and page are one snapshot, so the page holds exactly the rows the total leaves.
  const expected = Math.min(
    OUTBOX_PAGE_SIZE,
    Math.max(0, meta.total - (page - 1) * OUTBOX_PAGE_SIZE)
  );
  if (data.length !== expected) return null;
  if (!data.every((item) => isItem(item, status))) return null;
  return {
    items: data as OutboxEventSummary[],
    status,
    page,
    total: meta.total,
    counts: { FAILED: counts.FAILED, PENDING: counts.PENDING, PROCESSING: counts.PROCESSING },
    correlationId: meta.correlation_id,
  } as OutboxPage;
}

const KIND_BY_STATUS: Record<number, OutboxFailureKind> = {
  400: 'validation',
  401: 'session',
  403: 'forbidden',
};

/** The session token stored for this origin now (another tab may have replaced it). */
export function storedToken(): string | null {
  try {
    return typeof window === 'undefined' ? null : localStorage.getItem('shipde_session_ref');
  } catch {
    return null;
  }
}

function bodyCorrelation(body: unknown): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  return isCorrelation(meta?.correlation_id) ? meta.correlation_id : null;
}

/**
 * Read one page of the outbox queue. 401 and 403 are decided on the status line alone, before
 * (and without) reading the body; the header correlation ID is kept for support.
 */
export async function fetchOutboxPage(
  token: string,
  status: OutboxStatus,
  page: number,
  signal: AbortSignal
): Promise<OutboxPage> {
  const query = new URLSearchParams({
    status,
    page: String(page),
    page_size: String(OUTBOX_PAGE_SIZE),
  });
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/admin/jobs/outbox-events?${query}`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new OutboxApiError('unavailable');
  }
  const header = response.headers.get('x-correlation-id');
  const headerCorrelation = isCorrelation(header) ? header : null;
  const kind = response.ok ? null : (KIND_BY_STATUS[response.status] ?? 'unavailable');
  if (kind === 'session' || kind === 'forbidden') {
    void response.body?.cancel().catch(() => {});
    throw new OutboxApiError(kind, headerCorrelation);
  }
  const body: unknown = await response.json().catch(() => null);
  const correlation = bodyCorrelation(body) ?? headerCorrelation;
  if (kind) throw new OutboxApiError(kind, correlation);
  const decoded = decodeOutboxPage(body, status, page);
  if (!decoded) throw new OutboxApiError('unavailable', correlation);
  return decoded;
}
