import type { ExpectedReturn } from '@shipde/contracts';
import {
  CARRIERS,
  closed,
  CodLedgerApiError,
  getSessionJson,
  isObject,
  isUuid,
  isVnd,
  oneOf,
} from '@/features/cod-ledger/cod-ledger-api';

export const EXPECTED_RETURNS_PATH = '/api/v1/returns/expected';
export const RETURN_STATUSES = ['RETURNING', 'RETURNED'] as const;
export const PAGE_SIZES = [20, 50, 100] as const;
export type ExpectedReturnsPageSize = (typeof PAGE_SIZES)[number];

const DEFAULT_PAGE_SIZE: ExpectedReturnsPageSize = 50;

/** Page and page size live in the URL (`?page=&page_size=`), so reload and Back keep them. */
export function readQueueParams(search: string): {
  page: number;
  pageSize: ExpectedReturnsPageSize;
} {
  const params = new URLSearchParams(search);
  const rawPage = Number(params.get('page'));
  const rawSize = Number(params.get('page_size'));
  const pageSize = (PAGE_SIZES as readonly number[]).includes(rawSize)
    ? (rawSize as ExpectedReturnsPageSize)
    : DEFAULT_PAGE_SIZE;
  return { page: Number.isSafeInteger(rawPage) && rawPage > 1 ? rawPage : 1, pageSize };
}

export function queueSearch(page: number, pageSize: ExpectedReturnsPageSize): string {
  const params = new URLSearchParams();
  if (page > 1) params.set('page', String(page));
  if (pageSize !== DEFAULT_PAGE_SIZE) params.set('page_size', String(pageSize));
  const text = params.toString();
  return text ? `?${text}` : '';
}

export const RETURN_STATUS_LABELS: Record<ExpectedReturn['current_status'], string> = {
  RETURNING: 'Đang chuyển hoàn',
  RETURNED: 'Hãng báo đã hoàn',
};

const ROW_KEYS = [
  'shipment_id',
  'order_id',
  'order_code',
  'carrier_code',
  'tracking_code',
  'current_status',
  'warehouse_id',
  'branch_id',
  'returning_since',
  'return_record_id',
  'expected_return_at',
];

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

function isOptionalString(v: unknown): v is string | null {
  return v === null || typeof v === 'string';
}

export function isExpectedReturn(v: unknown): v is ExpectedReturn {
  return (
    isObject(v) &&
    closed(v, ROW_KEYS) &&
    isUuid(v.shipment_id) &&
    isUuid(v.order_id) &&
    typeof v.order_code === 'string' &&
    v.order_code.trim() !== '' &&
    oneOf(CARRIERS, v.carrier_code) &&
    typeof v.tracking_code === 'string' &&
    v.tracking_code.trim() !== '' &&
    oneOf(RETURN_STATUSES, v.current_status) &&
    isOptionalString(v.warehouse_id) &&
    isOptionalString(v.branch_id) &&
    (v.returning_since === null || isTimestamp(v.returning_since)) &&
    (v.return_record_id === null || isUuid(v.return_record_id)) &&
    (v.expected_return_at === null || isTimestamp(v.expected_return_at))
  );
}

export interface ExpectedReturnsPage {
  items: ExpectedReturn[];
  page: number;
  pageSize: number;
  total: number;
  correlationId: string;
}

export function decodeExpectedReturns(
  body: unknown,
  expectedPage: number,
  expectedPageSize: number
): ExpectedReturnsPage | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  const meta = body.meta;
  if (
    !isObject(meta) ||
    !closed(meta, ['correlation_id', 'page', 'page_size', 'total']) ||
    typeof meta.correlation_id !== 'string' ||
    meta.correlation_id.trim() === '' ||
    meta.page !== expectedPage ||
    meta.page_size !== expectedPageSize ||
    !isVnd(meta.total, 0)
  ) {
    return null;
  }
  if (
    !Array.isArray(body.data) ||
    body.data.length > expectedPageSize ||
    body.data.length > meta.total ||
    !body.data.every(isExpectedReturn)
  ) {
    return null;
  }
  return {
    items: body.data as ExpectedReturn[],
    page: meta.page,
    pageSize: meta.page_size,
    total: meta.total,
    correlationId: meta.correlation_id,
  };
}

export interface ExpectedReturnsQuery {
  page: number;
  pageSize: ExpectedReturnsPageSize;
  attempt: number;
}

export async function loadExpectedReturns(
  token: string,
  query: ExpectedReturnsQuery,
  signal: AbortSignal
): Promise<ExpectedReturnsPage> {
  const params = new URLSearchParams({
    page: String(query.page),
    page_size: String(query.pageSize),
  });
  const { body, correlationId } = await getSessionJson(
    token,
    `${EXPECTED_RETURNS_PATH}?${params.toString()}`,
    signal
  );
  const decoded = decodeExpectedReturns(body, query.page, query.pageSize);
  if (!decoded) throw new CodLedgerApiError('unavailable', correlationId);
  return decoded;
}
