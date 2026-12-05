import { createHash, randomBytes } from 'node:crypto';
import type { CarrierCodeEnum, ShipmentStatusEnum } from '@prisma/client';
import { currentState, freshnessState } from '../tracking/tracking-view';

/** D3: a link stays valid this many days after it is issued. */
export const LINK_TTL_DAYS = 14;
/** D5: the recipient sees at most this many events, newest first. */
export const MAX_RECIPIENT_EVENTS = 50;

/** 32 random bytes in base64url: exactly 43 characters of this alphabet. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** D2: a fresh 256-bit token. Only its hash is stored; the token is shown once. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Type-checked before the regex; anything else is an unknown link (D6). */
export function isTokenShape(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_SHAPE.test(value);
}

/** SHA-256, lowercase hex, matching the table's CHECK. */
export function tokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * D5: the link holder is not verified as the recipient, so the waybill keeps only its last four
 * characters (enough to match a carrier SMS); a code of eight or fewer characters is fully masked.
 */
export function maskTrackingCode(code: string): string {
  const chars = Array.from(code);
  if (chars.length <= 8) return '*'.repeat(chars.length);
  return '*'.repeat(chars.length - 4) + chars.slice(-4).join('');
}

export type RecipientShipmentRow = {
  carrier_code: CarrierCodeEnum;
  tracking_code: string;
  current_status: ShipmentStatusEnum;
};

export type RecipientEventRow = {
  id: string;
  raw_status: string;
  normalized_status: ShipmentStatusEnum;
  occurred_at: Date;
  received_at: Date;
  source: string;
};

/**
 * D5, minimum necessary data: carrier, masked waybill, canonical status, freshness and canonical
 * events. No shipment, order, shop, branch or warehouse id, no recipient contact, no money, no raw
 * carrier text or payload. `events` are already newest first and capped.
 */
export function recipientView(
  shipment: RecipientShipmentRow,
  events: RecipientEventRow[],
  total: number,
  lastReceived: Date | null,
  now: Date,
  linkExpiresAt: Date
) {
  const current = currentState(shipment.current_status, events[0]);
  return {
    carrier_code: shipment.carrier_code,
    tracking_code_masked: maskTrackingCode(shipment.tracking_code),
    current_status: current.status,
    current_status_at: current.at,
    freshness: freshnessState(current.status, lastReceived, now),
    events: events.map((event) => ({
      status: event.normalized_status,
      occurred_at: event.occurred_at.toISOString(),
    })),
    events_truncated: total > events.length,
    link_expires_at: linkExpiresAt.toISOString(),
  };
}
