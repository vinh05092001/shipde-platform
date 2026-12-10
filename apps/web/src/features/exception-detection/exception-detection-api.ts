import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type ShipmentStatus = components['schemas']['ShipmentStatus'];
export type ExceptionDetectionCase = components['schemas']['ExceptionDetectionCase'];
export type ExceptionDetection = components['schemas']['ExceptionDetection'];
export type ExceptionDetectionResponse = components['schemas']['ExceptionDetectionResponse'];

export type ExceptionDetectionApiResult =
  | {
      ok: true;
      data: ExceptionDetection;
      correlationId: string | null;
      evaluatedAt: string;
    }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; code: string | null; correlationId: string | null }
  | { ok: false; kind: 'not_found'; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const SHIPMENT_STATUSES: readonly ShipmentStatus[] = [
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
];

const EXCEPTION_TYPES: readonly ExceptionDetectionCase['exception_type'][] = [
  'PICKUP_DELAY',
  'STUCK_IN_TRANSIT',
  'DELIVERY_FAIL',
  'STATUS_MISMATCH',
];

const EXCEPTION_CASE_STATUSES: readonly ExceptionDetectionCase['status'][] = [
  'OPEN',
  'ASSIGNED',
  'CONTACTING',
  'WAITING_CUSTOMER',
  'REATTEMPT_REQUESTED',
  'WAITING_REATTEMPT',
  'RESCUED',
  'RETURNING',
  'RETURNED',
  'UNRESOLVED',
];

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));

function isShipmentStatus(v: unknown): v is ShipmentStatus {
  return typeof v === 'string' && (SHIPMENT_STATUSES as readonly string[]).includes(v);
}

function isExceptionType(v: unknown): v is ExceptionDetectionCase['exception_type'] {
  return typeof v === 'string' && (EXCEPTION_TYPES as readonly string[]).includes(v);
}

function isExceptionCaseStatus(v: unknown): v is ExceptionDetectionCase['status'] {
  return typeof v === 'string' && (EXCEPTION_CASE_STATUSES as readonly string[]).includes(v);
}

export function decodeExceptionDetectionCase(raw: unknown): ExceptionDetectionCase {
  if (
    !isObject(raw) ||
    !closed(raw, ['id', 'exception_type', 'status', 'deadline_at', 'created_at']) ||
    !isUuidString(raw.id) ||
    !isExceptionType(raw.exception_type) ||
    !isExceptionCaseStatus(raw.status) ||
    !isIsoDateTime(raw.deadline_at) ||
    !isIsoDateTime(raw.created_at)
  ) {
    throw new Error('invalid exception detection case');
  }
  return {
    id: raw.id,
    exception_type: raw.exception_type,
    status: raw.status,
    deadline_at: raw.deadline_at,
    created_at: raw.created_at,
  };
}

export function decodeExceptionDetection(raw: unknown): ExceptionDetection {
  if (
    !isObject(raw) ||
    !closed(raw, ['shipment_id', 'basis_status', 'basis_occurred_at', 'case', 'opened']) ||
    !isUuidString(raw.shipment_id) ||
    typeof raw.opened !== 'boolean'
  ) {
    throw new Error('invalid exception detection');
  }

  let basisStatus: ShipmentStatus | null = null;
  let basisOccurredAt: string | null = null;
  if (raw.basis_status === null) {
    if (raw.basis_occurred_at !== null) {
      throw new Error('basis_occurred_at must be null when basis_status is null');
    }
  } else {
    if (!isShipmentStatus(raw.basis_status) || !isIsoDateTime(raw.basis_occurred_at)) {
      throw new Error('invalid basis event');
    }
    basisStatus = raw.basis_status;
    basisOccurredAt = raw.basis_occurred_at;
  }

  const detectedCase = raw.case === null ? null : decodeExceptionDetectionCase(raw.case);
  if (raw.opened && detectedCase === null) {
    throw new Error('opened cannot be true without a case');
  }

  return {
    shipment_id: raw.shipment_id,
    basis_status: basisStatus,
    basis_occurred_at: basisOccurredAt,
    case: detectedCase,
    opened: raw.opened,
  };
}

export function decodeExceptionDetectionResponse(raw: unknown): {
  data: ExceptionDetection;
  correlationId: string | null;
  evaluatedAt: string;
} {
  if (
    !isObject(raw) ||
    !closed(raw, ['data', 'meta']) ||
    !isObject(raw.meta) ||
    !closed(raw.meta, ['correlation_id', 'evaluated_at']) ||
    typeof raw.meta.correlation_id !== 'string' ||
    !isIsoDateTime(raw.meta.evaluated_at)
  ) {
    throw new Error('invalid exception detection response');
  }
  return {
    data: decodeExceptionDetection(raw.data),
    correlationId: raw.meta.correlation_id.length > 0 ? raw.meta.correlation_id : null,
    evaluatedAt: raw.meta.evaluated_at,
  };
}

/**
 * FEAT-EXC-01 D7: body-free POST — omit Content-Type and body so the route-scoped body guard
 * never rejects the command with 400 VALIDATION_ERROR.
 */
export async function detectShipmentExceptions(
  token: string,
  shipmentId: string,
  signal?: AbortSignal
): Promise<ExceptionDetectionApiResult> {
  const url = `${API_BASE}/api/v1/shipments/${encodeURIComponent(shipmentId)}/exception-detection`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: null };
    }

    if (response.ok) {
      try {
        const parsed = decodeExceptionDetectionResponse(body);
        return {
          ok: true,
          data: parsed.data,
          correlationId: parsed.correlationId,
          evaluatedAt: parsed.evaluatedAt,
        };
      } catch {
        return { ok: false, kind: 'server', code: null, correlationId: null };
      }
    }

    const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
    const err = isObject(body) && isObject(body.error) ? body.error : null;
    const correlationId =
      meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
        ? meta.correlation_id
        : null;
    const code = err && typeof err.code === 'string' ? err.code : null;

    if (response.status === 401) return { ok: false, kind: 'unauthorized', correlationId };
    if (response.status === 403) return { ok: false, kind: 'forbidden', code, correlationId };
    if (response.status === 404) return { ok: false, kind: 'not_found', correlationId };
    if (response.status === 400) return { ok: false, kind: 'validation', code, correlationId };
    return { ok: false, kind: 'server', code, correlationId };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}
