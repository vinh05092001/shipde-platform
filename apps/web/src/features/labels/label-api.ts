import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ShipmentLabel } from '@shipde/contracts';
import { CARRIERS, STATUSES } from '../tracking/tracking-api';
import { isTimestamp } from '../tracking/timestamp';
import { isCode128B } from './code128';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/**
 * Why the API refused the label (409 LABEL_NOT_AVAILABLE, D4/D5; CARRIER_SWITCHED is FEAT-LBL-03 D9);
 * `UNKNOWN` when the body says nothing usable.
 */
export type NoLabelReason =
  | 'NOT_CREATED'
  | 'CANCELLED'
  | 'CARRIER_SWITCHED'
  | 'MISSING_SENDER'
  | 'UNKNOWN';

export type LabelFailureKind =
  /** 401: the session that asked is no longer valid. */
  | 'session'
  /** The stored session changed (another tab signed in or out): the answer is not shown. */
  | 'session_changed'
  | 'forbidden'
  /** 404: unknown, foreign, out-of-scope or malformed id (indistinguishable by design). */
  | 'not_found'
  /** 409: the shipment has no printable label (the screen's empty state). */
  | 'no_label'
  /** Network, 5xx, any other status or an answer outside the published contract. */
  | 'unavailable';

export class LabelError extends Error {
  constructor(
    readonly kind: LabelFailureKind,
    readonly correlationId: string | null = null,
    readonly reason: NoLabelReason = 'UNKNOWN'
  ) {
    super(kind);
    this.name = 'LabelError';
  }
}

export interface LabelRead {
  label: ShipmentLabel;
  generatedAt: string;
  correlationId: string;
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
/** Exactly these keys: every ShipmentLabelResponse object is closed (additionalProperties: false). */
export const hasKeys = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  isRecord(v) &&
  Object.keys(v).length === keys.length &&
  keys.every((key) => Object.hasOwn(v, key));
const oneOf = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isTextOrNull = (v: unknown) => v === null || typeof v === 'string';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const ADDRESS = ['address_line', 'ward', 'district', 'province'];

function isSender(v: unknown) {
  return (
    hasKeys(v, ['name', 'contact_name', 'phone', ...ADDRESS]) &&
    [v.name, v.contact_name, v.phone, v.address_line, v.district, v.province].every(isText) &&
    isTextOrNull(v.ward)
  );
}

function isRecipient(v: unknown) {
  return (
    hasKeys(v, ['name', 'phone', 'phone_masked', ...ADDRESS]) &&
    [v.name, v.phone, v.address_line, v.province].every(isText) &&
    typeof v.phone_masked === 'boolean' &&
    isTextOrNull(v.ward) &&
    isTextOrNull(v.district)
  );
}

const LABEL_KEYS = [
  'shipment_id',
  'order_id',
  'order_code',
  'carrier_code',
  'tracking_code',
  'status',
  'source',
  'barcode',
  'sender',
  'recipient',
  'cod_amount',
  'declared_weight_g',
  'shipment_created_at',
];

/** Strict decode of `ShipmentLabel` for the requested shipment (D9.4); anything else is null. */
export function decodeLabel(v: unknown, shipmentId: string): ShipmentLabel | null {
  if (!hasKeys(v, LABEL_KEYS)) return null;
  const { barcode, cod_amount: cod } = v;
  const valid =
    isUuid(v.shipment_id) &&
    isUuid(shipmentId) &&
    v.shipment_id.toLowerCase() === shipmentId.toLowerCase() &&
    isUuid(v.order_id) &&
    isText(v.order_code) &&
    oneOf(CARRIERS, v.carrier_code) &&
    isText(v.tracking_code) &&
    isCode128B(v.tracking_code) &&
    oneOf(STATUSES, v.status) &&
    v.source === 'SHIPDE_NORMALIZED' &&
    hasKeys(barcode, ['symbology', 'value']) &&
    barcode.symbology === 'CODE128' &&
    barcode.value === v.tracking_code &&
    isSender(v.sender) &&
    isRecipient(v.recipient) &&
    Number.isSafeInteger(cod) &&
    (cod as number) >= 0 &&
    Number.isSafeInteger(v.declared_weight_g) &&
    isTimestamp(v.shipment_created_at);
  return valid ? (v as unknown as ShipmentLabel) : null;
}

/** `ShipmentLabelResponse`: closed envelope and meta; a correlation id and the generation time. */
export function decodeResponse(body: unknown, shipmentId: string): LabelRead | null {
  if (!hasKeys(body, ['data', 'meta']) || !hasKeys(body.meta, ['correlation_id', 'generated_at']))
    return null;
  const { correlation_id: correlationId, generated_at: generatedAt } = body.meta;
  if (!isText(correlationId) || correlationId === '' || !isTimestamp(generatedAt)) return null;
  const label = decodeLabel(body.data, shipmentId);
  return label ? { label, generatedAt, correlationId } : null;
}

const REASONS: Record<string, NoLabelReason> = {
  'status:NOT_CREATED': 'NOT_CREATED',
  'status:CANCELLED': 'CANCELLED',
  'status:CARRIER_SWITCHED': 'CARRIER_SWITCHED',
  'warehouse_id:MISSING_SENDER': 'MISSING_SENDER',
};

/** The 409 body's reason and lookup code (D9.3); server text is never taken from it. */
export function decodeNoLabel(body: unknown): {
  reason: NoLabelReason;
  correlationId: string | null;
} {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta : null;
  const correlationId =
    meta && isText(meta.correlation_id) && meta.correlation_id !== '' ? meta.correlation_id : null;
  if (error?.code !== 'LABEL_NOT_AVAILABLE' || !Array.isArray(error.fields))
    return { reason: 'UNKNOWN', correlationId };
  const first: unknown = error.fields[0];
  const key = isRecord(first) ? `${String(first.field)}:${String(first.code)}` : '';
  return { reason: Object.hasOwn(REASONS, key) ? REASONS[key] : 'UNKNOWN', correlationId };
}

const KIND_BY_STATUS: Record<number, LabelFailureKind> = {
  401: 'session',
  403: 'forbidden',
  404: 'not_found',
};

/**
 * GET /api/v1/shipments/{id}/label. 401/403/404 are decided on the status line before any body is
 * read; a 409 body is read only for its reason and lookup code. Server text is never shown.
 */
export async function fetchLabel(
  token: string,
  shipmentId: string,
  signal: AbortSignal
): Promise<LabelRead> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/shipments/${encodeURIComponent(shipmentId)}/label`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new LabelError('unavailable');
  }
  const header = response.headers.get('x-correlation-id');
  if (response.status !== 200 && response.status !== 409)
    throw new LabelError(KIND_BY_STATUS[response.status] ?? 'unavailable', header);
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (response.status === 409) {
    const { reason, correlationId } = decodeNoLabel(body);
    throw new LabelError('no_label', correlationId ?? header, reason);
  }
  const read = decodeResponse(body, shipmentId);
  if (!read) throw new LabelError('unavailable', header);
  return read;
}
