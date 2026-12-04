import type { ShipmentCancelInput, ShipmentCancelResponse } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
/** The API answers PENDING after 20 s (D1); a little more covers the network. */
const CLIENT_TIMEOUT_MS = 25_000;

export type CancelReason = ShipmentCancelInput['reason_code'];
export type CancelRequest = ShipmentCancelResponse['data'];
export const REASONS: readonly CancelReason[] = [
  'CUSTOMER_REQUEST',
  'WRONG_INFORMATION',
  'OUT_OF_STOCK',
  'DUPLICATE',
  'OTHER',
];
const STATUSES = ['PENDING', 'CANCELLED', 'REJECTED', 'OUTCOME_UNKNOWN', 'MANUAL_REQUIRED'];
const FAILURES = [
  'CARRIER_REJECTED',
  'CARRIER_UNSUPPORTED',
  'CARRIER_PARTNER_CONFIRMATION_REQUIRED',
  'CARRIER_UNAVAILABLE',
];
const NEXT_ACTIONS = ['RETRY_SAME_KEY_LATER', 'NONE', 'RETRY_SAME_KEY', 'CANCEL_ON_CARRIER_PORTAL'];
const SHIPMENT_STATUSES = [
  ...['DRAFT', 'PICKING', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED'],
  ...['RETURNING', 'RETURNED', 'CANCELLED', 'LOST', 'DAMAGED'],
];
const CONFLICTS = [
  'SHIPMENT_ALREADY_CANCELLED',
  'SHIPMENT_NOT_CANCELLABLE',
  'CANCEL_IN_PROGRESS',
  'IDEMPOTENCY_CONFLICT',
  'CARRIER_ACTION_NOT_PERMITTED',
] as const;
const REQUEST_KEYS = [
  ...['cancel_request_id', 'shipment_id', 'status', 'failure_code', 'reason_code'],
  ...['attempt', 'shipment_status', 'next_action', 'created_at', 'updated_at'],
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type CancelFailure =
  | 'expired'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | Lowercase<(typeof CONFLICTS)[number]>
  | 'unavailable';

/** Carries a kind and a lookup code only; server text is never shown. */
export class CancelError extends Error {
  constructor(
    readonly kind: CancelFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'CancelError';
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const oneOf = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v);
const isTime = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v));

/** Strict decode of ShipmentCancelResponse for the shipment asked about (D14). */
export function decodeCancel(
  body: unknown,
  shipmentId: string
): { request: CancelRequest; correlationId: string } | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  const correlationId = body.meta.correlation_id;
  const d = body.data;
  if (typeof correlationId !== 'string' || !SAFE_ID.test(correlationId)) return null;
  if (!hasExactly(d, REQUEST_KEYS)) return null;
  const valid =
    typeof d.cancel_request_id === 'string' &&
    UUID.test(d.cancel_request_id) &&
    typeof d.shipment_id === 'string' &&
    d.shipment_id.toLowerCase() === shipmentId.toLowerCase() &&
    oneOf(d.status, STATUSES) &&
    (d.failure_code === null || oneOf(d.failure_code, FAILURES)) &&
    oneOf(d.reason_code, REASONS) &&
    Number.isSafeInteger(d.attempt) &&
    (d.attempt as number) >= 1 &&
    (d.attempt as number) <= 1000 &&
    oneOf(d.shipment_status, SHIPMENT_STATUSES) &&
    oneOf(d.next_action, NEXT_ACTIONS) &&
    isTime(d.created_at) &&
    isTime(d.updated_at);
  return valid ? { request: d as unknown as CancelRequest, correlationId } : null;
}

const KIND_BY_STATUS: Record<number, CancelFailure> = {
  401: 'expired',
  403: 'forbidden',
  404: 'not_found',
  400: 'invalid',
  413: 'invalid',
};

/** The failure an error answer stands for: 401/403/404 by status line, 409 by its code. */
export function failureOf(status: number, body: unknown): CancelFailure {
  if (status === 409) {
    const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
    const known = CONFLICTS.find((c) => c === code);
    return known ? (known.toLowerCase() as CancelFailure) : 'unavailable';
  }
  return KIND_BY_STATUS[status] ?? 'unavailable';
}

/**
 * Whether the held Idempotency-Key must be kept after this failure (D13): only an answer that
 * records nothing frees it; an unknown outcome or a request still in flight keeps it.
 */
export const keepsKey = (kind: CancelFailure) =>
  kind === 'unavailable' || kind === 'cancel_in_progress';

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/** POST cancelShipment with the held key (D13). An abort is rethrown for the caller to ignore. */
export async function postCancel(
  token: string,
  shipmentId: string,
  key: string,
  reason: CancelReason,
  onExpired: () => void,
  signal: AbortSignal
): Promise<{ request: CancelRequest; correlationId: string }> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1/shipments/${encodeURIComponent(shipmentId)}/cancel`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ confirm: true, reason_code: reason } satisfies ShipmentCancelInput),
      signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CancelError('unavailable', null);
  }
  // A 401 ends the session from the status line, even if the body never arrives.
  if (res.status === 401) onExpired();
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (res.status !== 200)
    throw new CancelError(failureOf(res.status, body), correlationOf(body, res));
  const decoded = decodeCancel(body, shipmentId);
  if (!decoded) throw new CancelError('unavailable', correlationOf(body, res));
  return decoded;
}
