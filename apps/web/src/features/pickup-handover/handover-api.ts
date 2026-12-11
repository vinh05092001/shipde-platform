import { sessionFetch as fetch } from '@/lib/session-transport';
import type { PickupHandover, PickupRequest } from '@shipde/contracts';
import { isTimestamp } from '../tracking/timestamp';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 20_000;
const MAX_SHIPMENTS = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REQUEST_KEYS = [
  ...['id', 'status', 'carrier_account_id', 'carrier_code', 'warehouse_id', 'pickup_date'],
  ...['shift', 'window_start', 'window_end', 'shipment_ids', 'created_by', 'created_at'],
  ...['cancelled_at', 'cancelled_by'],
];
const HANDOVER_KEYS = [
  ...['id', 'pickup_request_id', 'status', 'expected_count', 'handed_over_count'],
  ...['missing_count', 'items', 'recorded_by', 'recorded_at'],
];
const CONFLICTS = [
  'IDEMPOTENCY_CONFLICT',
  'HANDOVER_ALREADY_RECORDED',
  'PICKUP_NOT_DUE',
  'HANDOVER_NOT_ALLOWED',
  'PICKUP_NOT_OPEN',
] as const;

export type HandoverFailure =
  | 'expired'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | Lowercase<(typeof CONFLICTS)[number]>
  | 'unavailable';

/** Carries a kind and a lookup code only; server text is never shown (D9). */
export class HandoverError extends Error {
  constructor(
    readonly kind: HandoverFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'HandoverError';
  }
}

export interface Answer<T> {
  data: T;
  correlationId: string;
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const oneOf = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v);
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isCount = (v: unknown, min: number) =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= MAX_SHIPMENTS;
const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function envelope(body: unknown): { data: unknown; correlationId: string } | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  const id = body.meta.correlation_id;
  return typeof id === 'string' && SAFE_ID.test(id) ? { data: body.data, correlationId: id } : null;
}

/** Strict decode of PickupRequestEnvelope for the request asked about. */
export function decodeRequest(body: unknown, requestId: string): Answer<PickupRequest> | null {
  const env = envelope(body);
  const d = env?.data;
  if (!env || !hasExactly(d, REQUEST_KEYS)) return null;
  const ids = d.shipment_ids;
  // FEAT-PUP-01 A2 (D9): the cancel fields are set exactly when the request is cancelled.
  const cancelled =
    d.status === 'CANCELLED'
      ? isTimestamp(d.cancelled_at) && isUuid(d.cancelled_by)
      : d.cancelled_at === null && d.cancelled_by === null;
  const valid =
    cancelled &&
    isUuid(d.id) &&
    sameId(d.id, requestId) &&
    oneOf(d.status, ['REQUESTED', 'HANDED_OVER', 'CANCELLED']) &&
    [d.carrier_account_id, d.warehouse_id, d.created_by].every(isUuid) &&
    oneOf(d.carrier_code, ['GHN', 'GHTK', 'VIETTEL_POST', 'JT']) &&
    typeof d.pickup_date === 'string' &&
    DATE.test(d.pickup_date) &&
    oneOf(d.shift, ['MORNING', 'AFTERNOON', 'EVENING']) &&
    [d.window_start, d.window_end, d.created_at].every(isTimestamp) &&
    Array.isArray(ids) &&
    ids.length >= 1 &&
    ids.length <= MAX_SHIPMENTS &&
    ids.every(isUuid) &&
    new Set(ids.map((id: string) => id.toLowerCase())).size === ids.length;
  return valid ? { data: d as unknown as PickupRequest, correlationId: env.correlationId } : null;
}

/** Strict decode of PickupHandoverEnvelope: closed objects, the asked-for request, counts that add up. */
export function decodeHandover(body: unknown, requestId: string): Answer<PickupHandover> | null {
  const env = envelope(body);
  const d = env?.data;
  if (!env || !hasExactly(d, HANDOVER_KEYS) || !Array.isArray(d.items)) return null;
  const items = d.items as unknown[];
  const itemsValid = items.every(
    (item) =>
      hasExactly(item, ['shipment_id', 'outcome']) &&
      isUuid(item.shipment_id) &&
      oneOf(item.outcome, ['HANDED_OVER', 'MISSING'])
  );
  if (!itemsValid) return null;
  const ids = (items as { shipment_id: string }[]).map((i) => i.shipment_id.toLowerCase());
  if (new Set(ids).size !== ids.length) return null;
  const handed = (items as { outcome: string }[]).filter((i) => i.outcome === 'HANDED_OVER').length;
  const valid =
    isUuid(d.id) &&
    isUuid(d.pickup_request_id) &&
    sameId(d.pickup_request_id, requestId) &&
    isUuid(d.recorded_by) &&
    isTimestamp(d.recorded_at) &&
    isCount(d.expected_count, 1) &&
    isCount(d.handed_over_count, 0) &&
    isCount(d.missing_count, 0) &&
    d.expected_count === items.length &&
    d.handed_over_count === handed &&
    d.missing_count === items.length - handed &&
    d.status === (handed === items.length ? 'COMPLETE' : 'PARTIAL');
  return valid ? { data: d as unknown as PickupHandover, correlationId: env.correlationId } : null;
}

const KIND_BY_STATUS: Record<number, HandoverFailure> = {
  400: 'invalid',
  401: 'expired',
  403: 'forbidden',
  404: 'not_found',
  413: 'invalid',
};

/** The failure an error answer stands for: by status line, 409 by its code. */
export function failureOf(status: number, body: unknown): HandoverFailure {
  if (status === 409) {
    const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
    const known = CONFLICTS.find((c) => c === code);
    return known ? (known.toLowerCase() as HandoverFailure) : 'unavailable';
  }
  return KIND_BY_STATUS[status] ?? 'unavailable';
}

/** D10: only an answer that may have recorded something keeps the held key. */
export const keepsKey = (kind: HandoverFailure) => kind === 'unavailable';

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

interface Call {
  token: string;
  requestId: string;
  onExpired: () => void;
  signal: AbortSignal;
}

async function call<T>(
  c: Call,
  path: string,
  ok: number,
  decode: (body: unknown, requestId: string) => Answer<T> | null,
  init: RequestInit = {}
): Promise<Answer<T>> {
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/pickup-requests/${encodeURIComponent(c.requestId)}${path}`,
      {
        ...init,
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${c.token}`,
          ...init.headers,
        },
        signal: AbortSignal.any([c.signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
      }
    );
  } catch (error) {
    if (c.signal.aborted) throw error;
    throw new HandoverError('unavailable', null);
  }
  if (res.status === 401) c.onExpired();
  const body: unknown = await res.json().catch(() => null);
  if (c.signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (res.status !== ok)
    throw new HandoverError(failureOf(res.status, body), correlationOf(body, res));
  const decoded = decode(body, c.requestId);
  if (!decoded) throw new HandoverError('unavailable', correlationOf(body, res));
  return decoded;
}

/** getPickupRequest. */
export const getRequest = (c: Call) => call(c, '', 200, decodeRequest);

/** getPickupHandover; a 404 on a readable request means none is recorded yet (D9). */
export const getHandover = (c: Call) => call(c, '/handover', 200, decodeHandover);

/** recordPickupHandover with the held key and ticked ids (D10). */
export const postHandover = (c: Call, key: string, ids: readonly string[]) =>
  call(c, '/handover', 201, decodeHandover, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ handed_over_shipment_ids: [...ids] }),
  });
