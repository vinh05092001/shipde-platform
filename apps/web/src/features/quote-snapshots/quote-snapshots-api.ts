import { isDateTime } from '../shipment-drafts/date-time';
import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ChangedCarrierQuote, QuoteSnapshot, QuoteSnapshotBody } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  clientRequestId,
  closed,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const quoteSnapshotPath = (id: string) =>
  `/api/v1/quote-snapshots/${encodeURIComponent(id)}`;

const CARRIER_CODES = new Set<string>(['GHN', 'GHTK', 'VIETTEL_POST', 'JT']);
const EXPIRY_SOURCES = new Set<string>(['PROVIDER', 'PLATFORM_POLICY']);
const INTEGRITY_STATES = new Set<string>(['VERIFIED', 'MISMATCH']);
const SHA256_RE = /^[0-9a-f]{64}$/;

export type QuoteSnapshotFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'unavailable'
  | 'invalid';

export class QuoteSnapshotError extends Error {
  readonly kind: QuoteSnapshotFailureKind;
  readonly correlationId: string | null;

  constructor(kind: QuoteSnapshotFailureKind, correlationId: string | null) {
    super(quoteSnapshotErrorMessage(kind));
    this.name = 'QuoteSnapshotError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function quoteSnapshotErrorMessage(kind: QuoteSnapshotFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền xem đơn hàng và bằng chứng báo giá.';
    case 'not-found':
      return 'Không tìm thấy ảnh chụp báo giá này trong phạm vi đơn hàng được phép.';
    case 'invalid':
      return 'Dữ liệu ảnh chụp báo giá trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống bằng chứng báo giá tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function decodeBody(raw: unknown): QuoteSnapshotBody {
  if (!isObject(raw)) throw new Error('invalid');
  if (!closed(raw, ['body', 'sha256'])) throw new Error('invalid');
  if (
    !(raw.body === null || typeof raw.body === 'string') ||
    typeof raw.sha256 !== 'string' ||
    !SHA256_RE.test(raw.sha256)
  ) {
    throw new Error('invalid');
  }
  return { body: raw.body, sha256: raw.sha256 };
}

export type DecodedQuoteSnapshot = Omit<QuoteSnapshot, 'normalized'> & {
  normalized: Record<string, unknown>;
};

export function decodeQuoteSnapshot(raw: unknown): DecodedQuoteSnapshot {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'id',
      'order_id',
      'carrier_account_id',
      'carrier_code',
      'service_code',
      'request',
      'response',
      'normalized',
      'total_payable_vnd',
      'fee_catalog_revision',
      'adapter_version',
      'received_at',
      ...('leadtime_received_at' in raw ? ['leadtime_received_at'] : []),
      'expires_at',
      'expiry_source',
      'captured_by',
      'captured_at',
      'integrity',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.id) ||
    !isUuidString(raw.order_id) ||
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.carrier_code !== 'string' ||
    !CARRIER_CODES.has(raw.carrier_code) ||
    typeof raw.service_code !== 'string' ||
    !raw.service_code.trim() ||
    !isObject(raw.normalized) ||
    !isVnd(raw.total_payable_vnd, 0) ||
    typeof raw.fee_catalog_revision !== 'string' ||
    typeof raw.adapter_version !== 'string' ||
    ('leadtime_received_at' in raw && typeof raw.leadtime_received_at !== 'string') ||
    typeof raw.received_at !== 'string' ||
    typeof raw.expires_at !== 'string' ||
    typeof raw.expiry_source !== 'string' ||
    !EXPIRY_SOURCES.has(raw.expiry_source) ||
    !isUuidString(raw.captured_by) ||
    typeof raw.captured_at !== 'string' ||
    typeof raw.integrity !== 'string' ||
    !INTEGRITY_STATES.has(raw.integrity)
  ) {
    throw new Error('invalid');
  }

  return {
    id: raw.id,
    order_id: raw.order_id,
    carrier_account_id: raw.carrier_account_id,
    carrier_code: raw.carrier_code as QuoteSnapshot['carrier_code'],
    service_code: raw.service_code,
    request: decodeBody(raw.request),
    response: decodeBody(raw.response),
    normalized: raw.normalized,
    total_payable_vnd: raw.total_payable_vnd,
    fee_catalog_revision: raw.fee_catalog_revision,
    adapter_version: raw.adapter_version,
    received_at: raw.received_at,
    ...(typeof raw.leadtime_received_at === 'string' && {
      leadtime_received_at: raw.leadtime_received_at,
    }),
    expires_at: raw.expires_at,
    expiry_source: raw.expiry_source as QuoteSnapshot['expiry_source'],
    captured_by: raw.captured_by,
    captured_at: raw.captured_at,
    integrity: raw.integrity as QuoteSnapshot['integrity'],
  };
}

export function decodeSelectedQuote(
  raw: unknown,
  order: string,
  account: string,
  carrier: string,
  service: string,
  total: number
) {
  const quote = decodeQuoteSnapshot(raw);
  if (
    quote.order_id !== order ||
    quote.carrier_account_id !== account ||
    quote.carrier_code !== carrier ||
    quote.service_code !== service ||
    quote.total_payable_vnd !== total ||
    quote.integrity !== 'VERIFIED' ||
    !isDateTime(quote.received_at) ||
    !isDateTime(quote.expires_at)
  )
    throw new Error('INVALID_SNAPSHOT');
  return quote;
}

export function decodeChangedQuote(
  raw: unknown,
  carrier: string,
  service: string,
  previousTotal: number
): ChangedCarrierQuote | null {
  if (!isObject(raw) || !isObject(raw.error) || raw.error.code !== 'QUOTE_CHANGED') return null;
  const quote = raw.error.quote;
  if (
    !isObject(quote) ||
    typeof quote.source !== 'string' ||
    !CARRIER_CODES.has(quote.source) ||
    quote.source !== carrier ||
    quote.service_code !== service ||
    !isDateTime(quote.fetched_at) ||
    !isVnd(quote.total_fee_vnd, 0) ||
    quote.total_fee_vnd === previousTotal ||
    !Array.isArray(quote.fees) ||
    quote.fees.length < 1 ||
    quote.fees.length > 16
  )
    return null;

  const fees: ChangedCarrierQuote['fees'] = [];
  for (const fee of quote.fees) {
    if (
      !isObject(fee) ||
      typeof fee.code !== 'string' ||
      !/^[A-Z][A-Z_]{0,39}$/.test(fee.code) ||
      !isVnd(fee.amount_vnd, 0)
    )
      return null;
    fees.push({ code: fee.code, amount_vnd: fee.amount_vnd });
  }
  if (fees.reduce((sum, fee) => sum + fee.amount_vnd, 0) !== quote.total_fee_vnd) return null;
  return {
    source: quote.source as ChangedCarrierQuote['source'],
    service_code: service,
    fetched_at: quote.fetched_at,
    total_fee_vnd: quote.total_fee_vnd,
    fees,
  };
}

function readEnvelopeMeta(body: unknown): { correlationId: string | null; code: string | null } {
  if (!isObject(body)) return { correlationId: null, code: null };
  const correlationId =
    isObject(body.meta) && typeof body.meta.correlation_id === 'string'
      ? body.meta.correlation_id
      : null;
  const code = isObject(body.error) && typeof body.error.code === 'string' ? body.error.code : null;
  return { correlationId, code };
}

export async function fetchQuoteSnapshot(
  snapshotId: string,
  signal?: AbortSignal
): Promise<{ snapshot: DecodedQuoteSnapshot; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new QuoteSnapshotError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${quoteSnapshotPath(snapshotId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Correlation-Id': requestId,
      },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new QuoteSnapshotError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) {
    const { correlationId, code } = readEnvelopeMeta(body);
    const cid = correlationId || requestId;
    if (res.status === 401) {
      throw new QuoteSnapshotError(code === 'SESSION_INVALID' ? 'stale-session' : 'session', cid);
    }
    if (res.status === 403) throw new QuoteSnapshotError('forbidden', cid);
    if (res.status === 404) throw new QuoteSnapshotError('not-found', cid);
    throw new QuoteSnapshotError('unavailable', cid);
  }

  if (!isObject(body)) throw new QuoteSnapshotError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      snapshot: decodeQuoteSnapshot(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new QuoteSnapshotError('invalid', requestId);
  }
}
