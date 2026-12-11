import type { CarrierCodeEnum, ShipmentStatusEnum } from '@prisma/client';

/** D4: a non-final shipment not heard from for this many hours is STALE. */
export const STALE_AFTER_HOURS = 24;
/** D3: the timeline returns at most this many events, newest first; events_total gives the rest. */
export const MAX_EVENTS = 200;

/** Statuses after which no further carrier movement is expected (D4). */
export const FINAL: ReadonlySet<ShipmentStatusEnum> = new Set([
  'DELIVERED',
  'RETURNED',
  'CANCELLED',
  'LOST',
  'DAMAGED',
]);

export type TrackingEventRow = {
  id: string;
  raw_status: string;
  normalized_status: ShipmentStatusEnum;
  occurred_at: Date;
  received_at: Date;
  source: string;
};

export type TrackingShipmentRow = {
  id: string;
  order_id: string;
  carrier_code: CarrierCodeEnum;
  tracking_code: string;
  current_status: ShipmentStatusEnum;
};

/** Timeline order (D2): occurred_at decides; ties by later receipt, then id, so it is total. */
export const EVENT_ORDER = [
  { occurred_at: 'desc' as const },
  { received_at: 'desc' as const },
  { id: 'desc' as const },
];

/**
 * D2: the current state is the canonical status of the event that occurred last, not the one that
 * arrived last, so a late webhook for an older scan never moves the shipment backwards. Without any
 * event the stored shipment status stands.
 */
export function currentState(recorded: ShipmentStatusEnum, latest: TrackingEventRow | undefined) {
  if (!latest) return { status: recorded, source: 'SHIPMENT_RECORD' as const, at: null };
  return {
    status: latest.normalized_status,
    source: 'EVENT' as const,
    at: latest.occurred_at.toISOString(),
  };
}

/**
 * D4: NO_EVENTS before the first event, FINAL once the current status is final, STALE when the
 * last event was received more than STALE_AFTER_HOURS before `now`, else FRESH.
 */
export function freshnessState(
  status: ShipmentStatusEnum | 'DELIVERY_FAILED',
  lastReceived: Date | null,
  now: Date
) {
  if (!lastReceived) return 'NO_EVENTS' as const;
  if (status !== 'DELIVERY_FAILED' && FINAL.has(status)) return 'FINAL' as const;
  const age = now.getTime() - lastReceived.getTime();
  return age > STALE_AFTER_HOURS * 3600 * 1000 ? ('STALE' as const) : ('FRESH' as const);
}

/** One event as returned: canonical and raw status, never the raw payload. */
export function eventView(event: TrackingEventRow) {
  return {
    id: event.id,
    raw_status: event.raw_status,
    normalized_status: event.normalized_status,
    occurred_at: event.occurred_at.toISOString(),
    received_at: event.received_at.toISOString(),
    source: event.source,
  };
}

/**
 * The tracking view. Raw payloads are never returned: they can carry recipient data. `events` are
 * already in EVENT_ORDER and capped at MAX_EVENTS; `total` and `lastReceived` cover every event.
 */
export function trackingView(
  shipment: TrackingShipmentRow,
  events: TrackingEventRow[],
  total: number,
  lastReceived: Date | null,
  now: Date,
  failedDelivery = false
) {
  const current = currentState(shipment.current_status, events[0]);
  const status: ShipmentStatusEnum | 'DELIVERY_FAILED' =
    failedDelivery && current.source === 'EVENT' ? 'DELIVERY_FAILED' : current.status;
  return {
    shipment_id: shipment.id,
    order_id: shipment.order_id,
    carrier_code: shipment.carrier_code,
    tracking_code: shipment.tracking_code,
    current_status: status,
    current_status_source: current.source,
    current_status_at: current.at,
    recorded_status: shipment.current_status,
    freshness: {
      state: freshnessState(status, lastReceived, now),
      last_received_at: lastReceived ? lastReceived.toISOString() : null,
      stale_after_hours: STALE_AFTER_HOURS,
    },
    events: events.map(eventView),
    events_total: total,
    events_truncated: total > events.length,
  };
}
