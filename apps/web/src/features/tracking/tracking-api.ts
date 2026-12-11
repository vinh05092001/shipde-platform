import { readBrowserSession, sessionFetch as fetch } from '@/lib/session-transport';
import type { ShipmentTracking } from '@shipde/contracts';
import { isTimestamp } from './timestamp';

export { isTimestamp };

export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
export const STATUSES = [
  'DRAFT',
  'PICKING',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'RETURNING',
  'RETURNED',
  'CANCELLED',
  'LOST',
  'DAMAGED',
] as const;
const FRESHNESS = ['NO_EVENTS', 'FRESH', 'STALE', 'FINAL'] as const;
/** A1 returns at most this many events (`maxItems: 200`). */
const MAX_EVENTS = 200;

export type TrackingFailureKind =
  /** 401: the session that asked is no longer valid. */
  | 'session'
  /** The stored session changed (another tab signed in or out): the answer is not shown. */
  | 'session_changed'
  | 'forbidden'
  /** 404: unknown, foreign, out-of-scope or malformed shipment id (indistinguishable by design). */
  | 'not_found'
  /** Network, 5xx, any other status or an answer outside the published contract. */
  | 'unavailable';

export class TrackingError extends Error {
  constructor(
    readonly kind: TrackingFailureKind,
    readonly correlationId: string | null = null
  ) {
    super(kind);
    this.name = 'TrackingError';
  }
}

export interface TrackingRead {
  tracking: ShipmentTracking;
  /** Database clock of the read (`meta.evaluated_at`); freshness is measured against it. */
  evaluatedAt: string;
  correlationId: string;
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const oneOf = (list: readonly string[], v: unknown): v is string =>
  typeof v === 'string' && list.includes(v);
/** The object has exactly these keys: the A1 schemas are closed (additionalProperties: false). */
export const hasKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** Same UUID whatever the hex letter case (A1 looks ids up lowercased); non-UUIDs never match. */
export const sameUuid = (a: unknown, b: unknown) =>
  isUuid(a) && isUuid(b) && a.toLowerCase() === b.toLowerCase();
const EVENT_KEYS = [
  'id',
  'raw_status',
  'normalized_status',
  'occurred_at',
  'received_at',
  'source',
];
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
];

function isEvent(v: unknown) {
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

function isFreshness(v: unknown) {
  if (!isRecord(v) || !hasKeys(v, ['state', 'last_received_at', 'stale_after_hours'])) return false;
  if (!oneOf(FRESHNESS, v.state) || !Number.isSafeInteger(v.stale_after_hours)) return false;
  // D4: NO_EVENTS exactly when nothing was ever received.
  return v.state === 'NO_EVENTS' ? v.last_received_at === null : isTimestamp(v.last_received_at);
}

/** Strict decode of `ShipmentTracking` for the requested shipment; anything else is off-contract. */
export function decodeTracking(v: unknown, shipmentId: string): ShipmentTracking | null {
  if (!isRecord(v) || !hasKeys(v, TRACKING_KEYS)) return null;
  const events = v.events;
  if (!Array.isArray(events) || events.length > MAX_EVENTS || !events.every(isEvent)) return null;
  const ids = new Set(events.map((event: { id: string }) => event.id.toLowerCase()));
  if (ids.size !== events.length) return null;
  const total = v.events_total;
  if (!Number.isSafeInteger(total) || (total as number) < events.length) return null;
  const fromEvent = v.current_status_source === 'EVENT';
  const valid =
    sameUuid(v.shipment_id, shipmentId) &&
    isUuid(v.order_id) &&
    oneOf(CARRIERS, v.carrier_code) &&
    typeof v.tracking_code === 'string' &&
    (oneOf(STATUSES, v.current_status) || (fromEvent && v.current_status === 'DELIVERY_FAILED')) &&
    oneOf(['EVENT', 'SHIPMENT_RECORD'], v.current_status_source) &&
    (fromEvent ? isTimestamp(v.current_status_at) : v.current_status_at === null) &&
    oneOf(STATUSES, v.recorded_status) &&
    isFreshness(v.freshness) &&
    v.events_truncated === (total as number) > events.length;
  return valid ? (v as unknown as ShipmentTracking) : null;
}

/** `ShipmentTrackingResponse`: data and meta required; meta needs a correlation id and the clock. */
export function decodeResponse(body: unknown, shipmentId: string): TrackingRead | null {
  if (!isRecord(body) || !isRecord(body.meta)) return null;
  const { correlation_id: correlationId, evaluated_at: evaluatedAt } = body.meta;
  if (typeof correlationId !== 'string' || correlationId === '' || !isTimestamp(evaluatedAt))
    return null;
  const tracking = decodeTracking(body.data, shipmentId);
  return tracking ? { tracking, evaluatedAt, correlationId } : null;
}

const KIND_BY_STATUS: Record<number, TrackingFailureKind> = {
  401: 'session',
  403: 'forbidden',
  404: 'not_found',
};

/** The session token stored for this origin now (another tab may have replaced or removed it). */
export function storedSessionToken(): string | null {
  try {
    return typeof window === 'undefined' ? null : readBrowserSession();
  } catch {
    return null;
  }
}

/** Whether a shipment exists for this session: 404 is `missing`; 403 and other failures are unknown. */
export async function checkShipment(
  token: string,
  shipmentId: string,
  signal: AbortSignal
): Promise<'found' | 'missing' | 'unknown'> {
  try {
    await fetchTracking(token, shipmentId, signal);
    return 'found';
  } catch (error) {
    return error instanceof TrackingError && error.kind === 'not_found' ? 'missing' : 'unknown';
  }
}

/**
 * GET /api/v1/shipments/{id}/tracking. Failures are decided on the status line alone, before any
 * body is read, so a 401/403/404 holds even if the body never arrives. Server text is never shown.
 */
export async function fetchTracking(
  token: string,
  shipmentId: string,
  signal: AbortSignal
): Promise<TrackingRead> {
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}/api/v1/shipments/${encodeURIComponent(shipmentId)}/tracking`,
      {
        cache: 'no-store',
        signal,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    throw new TrackingError('unavailable');
  }
  const headerCorrelation = response.headers.get('x-correlation-id');
  if (response.status !== 200)
    throw new TrackingError(KIND_BY_STATUS[response.status] ?? 'unavailable', headerCorrelation);
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const read = decodeResponse(body, shipmentId);
  if (!read) throw new TrackingError('unavailable', headerCorrelation);
  return read;
}
