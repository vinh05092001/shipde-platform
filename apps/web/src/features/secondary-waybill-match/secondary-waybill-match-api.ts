import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type WaybillMatch = components['schemas']['WaybillMatch'];
export type CarrierCode = components['schemas']['CarrierCode'];
export type ShipmentStatus = components['schemas']['ShipmentStatus'];

export type WaybillMatchApiResult =
  | { ok: true; data: WaybillMatch; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; correlationId: string | null }
  | { ok: false; kind: 'not_found'; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
      retryable: boolean;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const CARRIERS = new Set<string>(['GHN', 'GHTK', 'VIETTEL_POST', 'JT']);
const SHIPMENT_STATUSES = new Set<string>([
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
]);
const REASONS = new Set<string>(['NO_CANDIDATE', 'AMBIGUOUS_CANDIDATES', 'NO_SOURCE_ORDER_ID']);

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);

function hasControlOrLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export type WaybillMatchField = 'carrierAccountId' | 'waybill' | 'sourceOrderId';

export function validateWaybillMatchQuery(input: {
  carrierAccountId: string;
  waybill: string;
  sourceOrderId: string;
}): { field: WaybillMatchField; message: string } | null {
  const accountId = input.carrierAccountId.trim();
  if (!accountId || !isUuid(accountId)) {
    return {
      field: 'carrierAccountId',
      message: 'Vui lòng nhập đúng mã tài khoản hãng vận chuyển.',
    };
  }
  const wb = input.waybill.trim();
  if (!wb) return { field: 'waybill', message: 'Vui lòng nhập mã vận đơn cần đối khớp.' };
  if (wb.length > 64 || hasControlOrLoneSurrogate(wb)) {
    return {
      field: 'waybill',
      message: 'Mã vận đơn tối đa 64 ký tự và không chứa ký tự điều khiển.',
    };
  }
  const so = input.sourceOrderId.trim();
  if (so.length > 0) {
    const cpCount = Array.from(so).length;
    if (cpCount > 128 || hasControlOrLoneSurrogate(so)) {
      return {
        field: 'sourceOrderId',
        message: 'Mã đơn hàng nguồn tối đa 128 ký tự và không chứa ký tự điều khiển.',
      };
    }
  }
  return null;
}

export function decodeWaybillMatch(raw: unknown): WaybillMatch {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'carrier_account_id',
      'normalized_waybill',
      'normalization_version',
      'source_order_id',
      'rule',
      'status',
      'reason',
      'shipment',
    ]) ||
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.normalized_waybill !== 'string' ||
    raw.normalized_waybill.trim().length === 0 ||
    raw.normalization_version !== 1 ||
    (raw.source_order_id !== null &&
      (typeof raw.source_order_id !== 'string' || raw.source_order_id.length === 0)) ||
    (raw.rule !== 'PRIMARY_EXACT' && raw.rule !== 'SECONDARY_EXACT') ||
    (raw.status !== 'MATCHED' && raw.status !== 'NO_MATCH' && raw.status !== 'AMBIGUOUS') ||
    (raw.reason !== null && (typeof raw.reason !== 'string' || !REASONS.has(raw.reason)))
  ) {
    throw new Error('invalid waybill match');
  }

  // Enforce D1/D3/D4 invariants
  if (raw.rule === 'SECONDARY_EXACT' && raw.source_order_id === null) {
    throw new Error('secondary rule requires source_order_id');
  }
  if (raw.status === 'MATCHED' && (raw.reason !== null || raw.shipment === null)) {
    throw new Error('MATCHED must have null reason and non-null shipment');
  }
  if (raw.status !== 'MATCHED' && (raw.reason === null || raw.shipment !== null)) {
    throw new Error('non-MATCHED must have reason and null shipment');
  }
  if (raw.status === 'AMBIGUOUS' && raw.reason !== 'AMBIGUOUS_CANDIDATES') {
    throw new Error('AMBIGUOUS must have AMBIGUOUS_CANDIDATES reason');
  }

  let shipment: WaybillMatch['shipment'] = null;
  if (raw.shipment !== null) {
    if (
      !isObject(raw.shipment) ||
      !closed(raw.shipment, [
        'id',
        'order_id',
        'order_code',
        'carrier_code',
        'tracking_code',
        'current_status',
      ]) ||
      !isUuidString(raw.shipment.id) ||
      !isUuidString(raw.shipment.order_id) ||
      typeof raw.shipment.order_code !== 'string' ||
      raw.shipment.order_code.trim().length === 0 ||
      typeof raw.shipment.carrier_code !== 'string' ||
      !CARRIERS.has(raw.shipment.carrier_code) ||
      typeof raw.shipment.tracking_code !== 'string' ||
      raw.shipment.tracking_code.trim().length === 0 ||
      typeof raw.shipment.current_status !== 'string' ||
      !SHIPMENT_STATUSES.has(raw.shipment.current_status)
    ) {
      throw new Error('invalid matched shipment');
    }
    shipment = {
      id: raw.shipment.id,
      order_id: raw.shipment.order_id,
      order_code: raw.shipment.order_code,
      carrier_code: raw.shipment.carrier_code as CarrierCode,
      tracking_code: raw.shipment.tracking_code,
      current_status: raw.shipment.current_status as ShipmentStatus,
    };
  }

  return {
    carrier_account_id: raw.carrier_account_id,
    normalized_waybill: raw.normalized_waybill,
    normalization_version: 1,
    source_order_id: raw.source_order_id,
    rule: raw.rule,
    status: raw.status,
    reason: raw.reason as WaybillMatch['reason'],
    shipment,
  };
}

export async function lookupWaybillMatch(
  token: string,
  query: { carrierAccountId: string; waybill: string; sourceOrderId: string },
  signal?: AbortSignal
): Promise<WaybillMatchApiResult> {
  const params = new URLSearchParams({
    carrier_account_id: query.carrierAccountId.trim(),
    waybill: query.waybill.trim(),
  });
  const trimmedOrderId = query.sourceOrderId.trim();
  if (trimmedOrderId) params.set('source_order_id', trimmedOrderId);

  const url = `${API_BASE}/api/v1/waybill-matches?${params.toString()}`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: null, retryable: true };
    }

    if (response.ok) {
      if (
        !isObject(body) ||
        !closed(body, ['data', 'meta']) ||
        !isObject(body.meta) ||
        !closed(body.meta, ['correlation_id']) ||
        typeof body.meta.correlation_id !== 'string'
      ) {
        return { ok: false, kind: 'server', code: null, correlationId: null, retryable: false };
      }
      const cid = body.meta.correlation_id.length > 0 ? body.meta.correlation_id : null;
      try {
        return { ok: true, data: decodeWaybillMatch(body.data), correlationId: cid };
      } catch {
        return { ok: false, kind: 'server', code: null, correlationId: cid, retryable: false };
      }
    }

    const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
    const err = isObject(body) && isObject(body.error) ? body.error : null;
    const correlationId =
      meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
        ? meta.correlation_id
        : null;
    const code = err && typeof err.code === 'string' ? err.code : null;
    const retryable = Boolean(err && err.retryable === true);

    if (response.status === 401) return { ok: false, kind: 'unauthorized', correlationId };
    if (response.status === 403) return { ok: false, kind: 'forbidden', correlationId };
    if (response.status === 404) return { ok: false, kind: 'not_found', correlationId };
    if (response.status === 400) {
      return { ok: false, kind: 'validation', code, correlationId, retryable: false };
    }
    return {
      ok: false,
      kind: 'server',
      code,
      correlationId,
      retryable: response.status >= 500 || retryable,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}
