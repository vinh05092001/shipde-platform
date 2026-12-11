import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ShipmentTracking, ShipmentTrackingEventPageResponse } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject } from '@/features/cod-ledger/cod-ledger-api';
import { isTimestamp } from '@/features/tracking/timestamp';
import {
  CARRIERS,
  hasKeys,
  isRecord,
  isUuid,
  sameUuid,
  STATUSES,
  type TrackingRead,
} from '@/features/tracking/tracking-api';

export type TrackingEventItem = ShipmentTracking['events'][number];
export type TrackingEventPageData = ShipmentTrackingEventPageResponse['data'];

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const WAYBILL_TRACKING_PREFIX = '/api/v1/tracking/waybills';
export const DEFAULT_EVENTS_PAGE_LIMIT = 50;

const MAX_EVENTS = 200;
const WAYBILL_RE = /^[A-Z0-9._-]{1,128}$/;
const FRESHNESS = ['NO_EVENTS', 'FRESH', 'STALE', 'FINAL'] as const;
const EVENT_KEYS = [
  'id',
  'raw_status',
  'normalized_status',
  'occurred_at',
  'received_at',
  'source',
] as const;
const TRACKING_KEYS = [
  'shipment_id',
  'order_id',
  'carrier_code',
  'tracking_code',
  'current_status',
  'current_status_source',
  'current_status_at',
  'recorded_status',
  'freshness',
  'events',
  'events_total',
  'events_truncated',
] as const;
const EVENT_PAGE_KEYS = ['shipment_id', 'events', 'next_cursor'] as const;

export type WaybillCarrierFilter = '' | ShipmentTracking['carrier_code'];

export interface WaybillLookupQuery {
  waybill: string;
  carrier: WaybillCarrierFilter;
}

export interface TrackingEventPageRead {
  page: TrackingEventPageData;
  pageSize: number;
  correlationId: string;
}

export type WaybillTrackingFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'validation'
  | 'invalid'
  | 'unavailable';

export class WaybillTrackingError extends Error {
  readonly kind: WaybillTrackingFailureKind;
  readonly correlationId: string | null;

  constructor(kind: WaybillTrackingFailureKind, correlationId: string | null) {
    super(waybillTrackingErrorMessage(kind));
    this.name = 'WaybillTrackingError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function waybillTrackingErrorMessage(kind: WaybillTrackingFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền theo dõi vận đơn và ngoại lệ (shipment:track_exceptions).';
    case 'not-found':
      return 'Không tìm thấy vận đơn khớp mã này trong cửa hàng hoặc phạm vi chi nhánh, kho được cấp.';
    case 'validation':
      return 'Tham số tra cứu hành trình vận đơn chưa hợp lệ.';
    case 'invalid':
      return 'Dữ liệu hành trình vận đơn trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống tra cứu hành trình tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function oneOf(list: readonly string[], v: unknown): v is string {
  return typeof v === 'string' && list.includes(v);
}

/** D8 stored-form normalization: NFC, remove all whitespace, upper case. */
export function normalizeWaybillCode(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, '').toUpperCase();
}

export function buildWaybillLookupQuery(form: {
  waybill: string;
  carrier: string;
}): { query: WaybillLookupQuery } | { error: string } {
  const waybill = normalizeWaybillCode(form.waybill);
  if (!waybill) {
    return { error: 'Vui lòng nhập mã vận đơn cần tra cứu.' };
  }
  if (!WAYBILL_RE.test(waybill)) {
    return {
      error:
        'Mã vận đơn chỉ gồm chữ cái A–Z, chữ số 0–9, dấu chấm (.), gạch nối (-) hoặc gạch dưới (_) và tối đa 128 ký tự.',
    };
  }
  const carrier = form.carrier.trim();
  if (carrier !== '' && !oneOf(CARRIERS, carrier)) {
    return { error: 'Hãng vận chuyển không hợp lệ.' };
  }
  return { query: { waybill, carrier: carrier as WaybillCarrierFilter } };
}

function isTrackingEvent(v: unknown): v is TrackingEventItem {
  return (
    isRecord(v) &&
    hasKeys(v, EVENT_KEYS) &&
    isUuid(v.id) &&
    typeof v.raw_status === 'string' &&
    oneOf(STATUSES, v.normalized_status) &&
    isTimestamp(v.occurred_at) &&
    isTimestamp(v.received_at) &&
    typeof v.source === 'string'
  );
}

function isFreshness(v: unknown): boolean {
  if (!isRecord(v) || !hasKeys(v, ['state', 'last_received_at', 'stale_after_hours'])) return false;
  if (!oneOf(FRESHNESS, v.state) || !Number.isSafeInteger(v.stale_after_hours)) return false;
  return v.state === 'NO_EVENTS' ? v.last_received_at === null : isTimestamp(v.last_received_at);
}

export function decodeWaybillTrackingResponse(
  body: unknown,
  query: WaybillLookupQuery
): TrackingRead | null {
  if (!isRecord(body) || !isRecord(body.meta) || !isRecord(body.data)) return null;
  const { correlation_id: correlationId, evaluated_at: evaluatedAt } = body.meta;
  if (
    typeof correlationId !== 'string' ||
    correlationId.trim() === '' ||
    !isTimestamp(evaluatedAt)
  ) {
    return null;
  }
  const v = body.data;
  if (!hasKeys(v, TRACKING_KEYS)) return null;
  const events = v.events;
  if (!Array.isArray(events) || events.length > MAX_EVENTS || !events.every(isTrackingEvent)) {
    return null;
  }
  const ids = new Set(events.map((event) => event.id.toLowerCase()));
  if (ids.size !== events.length) return null;
  const total = v.events_total;
  if (!Number.isSafeInteger(total) || (total as number) < events.length) return null;
  const fromEvent = v.current_status_source === 'EVENT';
  const valid =
    isUuid(v.shipment_id) &&
    isUuid(v.order_id) &&
    oneOf(CARRIERS, v.carrier_code) &&
    (query.carrier === '' || v.carrier_code === query.carrier) &&
    typeof v.tracking_code === 'string' &&
    normalizeWaybillCode(v.tracking_code) === query.waybill &&
    (oneOf(STATUSES, v.current_status) || (fromEvent && v.current_status === 'DELIVERY_FAILED')) &&
    oneOf(['EVENT', 'SHIPMENT_RECORD'], v.current_status_source) &&
    (fromEvent ? isTimestamp(v.current_status_at) : v.current_status_at === null) &&
    oneOf(STATUSES, v.recorded_status) &&
    isFreshness(v.freshness) &&
    v.events_truncated === (total as number) > events.length;
  if (!valid) return null;
  return {
    tracking: v as unknown as ShipmentTracking,
    evaluatedAt,
    correlationId,
  };
}

export function decodeTrackingEventPageResponse(
  body: unknown,
  shipmentId: string,
  expectedLimit: number
): TrackingEventPageRead | null {
  if (!isRecord(body) || !isRecord(body.meta) || !isRecord(body.data)) return null;
  if (!closed(body, ['data', 'meta'])) return null;
  const { correlation_id: correlationId, page_size: pageSize } = body.meta;
  if (typeof correlationId !== 'string' || correlationId.trim() === '') return null;
  if (!Number.isSafeInteger(pageSize) || pageSize !== expectedLimit) return null;
  const d = body.data;
  if (!hasKeys(d, EVENT_PAGE_KEYS)) return null;
  if (!sameUuid(d.shipment_id, shipmentId)) return null;
  const events = d.events;
  if (!Array.isArray(events) || events.length > MAX_EVENTS || !events.every(isTrackingEvent)) {
    return null;
  }
  const ids = new Set(events.map((event) => event.id.toLowerCase()));
  if (ids.size !== events.length) return null;
  if (d.next_cursor !== null && !isUuid(d.next_cursor)) return null;
  return {
    page: {
      shipment_id: d.shipment_id as string,
      events,
      next_cursor: d.next_cursor as string | null,
    },
    pageSize,
    correlationId,
  };
}

function readEnvelopeMeta(body: unknown): { correlationId: string | null; code: string | null } {
  if (!isObject(body)) return { correlationId: null, code: null };
  const correlationId =
    isObject(body.meta) &&
    typeof body.meta.correlation_id === 'string' &&
    body.meta.correlation_id.trim() !== ''
      ? body.meta.correlation_id
      : null;
  const code = isObject(body.error) && typeof body.error.code === 'string' ? body.error.code : null;
  return { correlationId, code };
}

function throwForStatus(
  status: number,
  body: unknown,
  headerCorrelation: string | null,
  requestId: string
): never {
  const { correlationId, code } = readEnvelopeMeta(body);
  const cid = correlationId || headerCorrelation || requestId;
  if (status === 401) {
    throw new WaybillTrackingError(code === 'SESSION_INVALID' ? 'stale-session' : 'session', cid);
  }
  if (status === 403) throw new WaybillTrackingError('forbidden', cid);
  if (status === 404) throw new WaybillTrackingError('not-found', cid);
  if (status === 400) throw new WaybillTrackingError('validation', cid);
  throw new WaybillTrackingError('unavailable', cid);
}

export async function fetchTrackingByWaybill(
  query: WaybillLookupQuery,
  signal?: AbortSignal
): Promise<TrackingRead> {
  const token = storedSessionToken();
  if (!token) throw new WaybillTrackingError('session', null);

  const search = query.carrier ? `?carrier=${encodeURIComponent(query.carrier)}` : '';
  const url = `${API_BASE}${WAYBILL_TRACKING_PREFIX}/${encodeURIComponent(query.waybill)}${search}`;
  const requestId = clientRequestId();

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Correlation-Id': requestId,
      },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new WaybillTrackingError('unavailable', requestId);
  }

  const body: unknown = await res.json().catch(() => null);
  const headerCorrelation = res.headers.get('x-correlation-id')?.trim() || null;

  if (res.status !== 200) {
    throwForStatus(res.status, body, headerCorrelation, requestId);
  }

  const decoded = decodeWaybillTrackingResponse(body, query);
  if (!decoded) {
    throw new WaybillTrackingError('invalid', headerCorrelation || requestId);
  }
  return decoded;
}

export async function fetchOlderTrackingEvents(
  shipmentId: string,
  beforeEventId: string,
  limit = DEFAULT_EVENTS_PAGE_LIMIT,
  signal?: AbortSignal
): Promise<TrackingEventPageRead> {
  const token = storedSessionToken();
  if (!token) throw new WaybillTrackingError('session', null);

  const params = new URLSearchParams({
    before: beforeEventId,
    limit: String(limit),
  });
  const url = `${API_BASE}/api/v1/shipments/${encodeURIComponent(shipmentId)}/tracking/events?${params.toString()}`;
  const requestId = clientRequestId();

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Correlation-Id': requestId,
      },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new WaybillTrackingError('unavailable', requestId);
  }

  const body: unknown = await res.json().catch(() => null);
  const headerCorrelation = res.headers.get('x-correlation-id')?.trim() || null;

  if (res.status !== 200) {
    throwForStatus(res.status, body, headerCorrelation, requestId);
  }

  const decoded = decodeTrackingEventPageResponse(body, shipmentId, limit);
  if (!decoded) {
    throw new WaybillTrackingError('invalid', headerCorrelation || requestId);
  }
  return decoded;
}
