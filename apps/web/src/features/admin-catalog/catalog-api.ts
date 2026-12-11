import { sessionFetch as fetch } from '@/lib/session-transport';
import type { CarrierCatalogRevisionSummary } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const REVISIONS_PATH = '/api/v1/admin/carrier-catalog/revisions';

/** A1 D3: the API returns at most this many revisions and flags the rest as truncated. */
export const REVISION_LIMIT = 100;
/** The `catalog_revision` column length (VARCHAR(40)). */
const REVISION_MAX = 40;

export type CatalogFailureKind = 'session' | 'forbidden' | 'unavailable';

/** D14: fixed Vietnamese text per kind; server messages are never shown. */
const MESSAGES: Record<CatalogFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  forbidden:
    'Chỉ quản trị viên Ship Dễ đang hoạt động, không thuộc cửa hàng nào, mới xem được danh mục hãng vận chuyển.',
  unavailable: 'Chưa tải được danh sách phiên bản danh mục. Không có dữ liệu nào bị thay đổi.',
};

export class CatalogApiError extends Error {
  constructor(
    readonly kind: CatalogFailureKind,
    readonly correlationId: string | null = null
  ) {
    super(MESSAGES[kind]);
    this.name = 'CatalogApiError';
  }
}

export interface CatalogRevisionList {
  items: CarrierCatalogRevisionSummary[];
  liveRevision: string;
  truncated: boolean;
  correlationId: string;
}

const COUNT_KEYS = [
  'carriers',
  'services',
  'statuses',
  'fee_components',
  'mappings',
  'unmapped_mappings',
] as const;
const ITEM_KEYS = ['catalog_revision', 'live', 'counts'] as const;
const META_KEYS = ['correlation_id', 'live_revision', 'truncated'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Closed schema: exactly these keys, none missing and none extra. */
const hasKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const PRINTABLE = /^[\x21-\x7e]+$/;
const isRevision = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= REVISION_MAX && PRINTABLE.test(v);
/** A required, printable correlation ID of sane length. */
const isCorrelation = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 128 && PRINTABLE.test(v);

function isItem(v: unknown, liveRevision: string): v is CarrierCatalogRevisionSummary {
  if (!isRecord(v) || !hasKeys(v, ITEM_KEYS) || !isRevision(v.catalog_revision)) return false;
  if (v.live !== (v.catalog_revision === liveRevision)) return false;
  const counts = v.counts;
  if (!isRecord(counts) || !hasKeys(counts, COUNT_KEYS)) return false;
  if (!COUNT_KEYS.every((key) => isCount(counts[key]))) return false;
  // Unmapped rows are a subset of the revision's mapping rows.
  return (counts.unmapped_mappings as number) <= (counts.mappings as number);
}

/** D14: strict decode of CarrierCatalogRevisionListResponse; null when off-contract. */
export function decodeRevisionList(body: unknown): CatalogRevisionList | null {
  if (!isRecord(body) || !hasKeys(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!Array.isArray(data) || !isRecord(meta) || !hasKeys(meta, META_KEYS)) return null;
  const { correlation_id, live_revision, truncated } = meta;
  if (!isCorrelation(correlation_id) || !isRevision(live_revision)) return null;
  if (typeof truncated !== 'boolean' || data.length > REVISION_LIMIT) return null;
  if (truncated && data.length !== REVISION_LIMIT) return null;
  if (!data.every((item) => isItem(item, live_revision))) return null;
  const items = data as CarrierCatalogRevisionSummary[];
  if (new Set(items.map((item) => item.catalog_revision)).size !== items.length) return null;
  return {
    items: items.map((item) => ({
      catalog_revision: item.catalog_revision,
      live: item.live,
      counts: { ...item.counts },
    })),
    liveRevision: live_revision,
    truncated,
    correlationId: correlation_id,
  };
}

function bodyCorrelation(body: unknown): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  return isCorrelation(meta?.correlation_id) ? meta.correlation_id : null;
}

/**
 * D13: read the revision inventory. 401 and 403 are decided on the status line alone, before (and
 * without) reading the body; the header correlation ID is kept for support.
 */
export async function fetchCatalogRevisions(
  token: string,
  signal: AbortSignal
): Promise<CatalogRevisionList> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${REVISIONS_PATH}`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CatalogApiError('unavailable');
  }
  const header = response.headers.get('x-correlation-id');
  const headerCorrelation = isCorrelation(header) ? header : null;
  if (response.status === 401 || response.status === 403) {
    void response.body?.cancel().catch(() => {});
    throw new CatalogApiError(response.status === 401 ? 'session' : 'forbidden', headerCorrelation);
  }
  const body: unknown = await response.json().catch(() => null);
  const correlation = bodyCorrelation(body) ?? headerCorrelation;
  const decoded = response.ok ? decodeRevisionList(body) : null;
  if (!decoded) throw new CatalogApiError('unavailable', correlation);
  return decoded;
}
