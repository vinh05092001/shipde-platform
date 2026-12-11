import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ShipmentCarrierSwitchAccount, ShipmentCarrierSwitchPlan } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  CARRIERS,
  closed,
  CodLedgerApiError,
  clientRequestId,
  isObject,
  isUuid,
  isVnd,
  oneOf,
} from '@/features/cod-ledger/cod-ledger-api';
import { SHIPMENT_STATUS_LABEL } from '@/features/exceptions/labels';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const SWITCH_STAGES = ['BEFORE_PICKUP', 'AFTER_PICKUP', 'CLOSED'] as const;
export const BLOCKED_REASONS = [
  'SHIPMENT_CLOSED',
  'AFTER_PICKUP',
  'SCOPE_READ_ONLY',
  'NO_USABLE_ACCOUNT',
] as const;
export const ACCOUNT_OUTCOMES = [
  'READY',
  'ACCOUNT_NOT_USABLE',
  'CARRIER_UNSUPPORTED',
  'CARRIER_UNAVAILABLE',
] as const;

const SHIPMENT_STATUSES = Object.keys(SHIPMENT_STATUS_LABEL);

export const STAGE_LABELS: Record<ShipmentCarrierSwitchPlan['stage'], string> = {
  BEFORE_PICKUP: 'Trước khi bàn giao cho hãng',
  AFTER_PICKUP: 'Sau khi bàn giao cho hãng',
  CLOSED: 'Vận đơn đã kết thúc',
};

export const BLOCKED_REASON_LABELS: Record<
  Exclude<ShipmentCarrierSwitchPlan['blocked_reason'], null>,
  string
> = {
  AFTER_PICKUP: 'Đã bàn giao cho hãng',
  SHIPMENT_CLOSED: 'Vận đơn đã kết thúc',
  SCOPE_READ_ONLY: 'Không có quyền sửa kho này',
  NO_USABLE_ACCOUNT: 'Chưa có tài khoản hãng dùng được',
};

export const ACCOUNT_OUTCOME_LABELS: Record<ShipmentCarrierSwitchAccount['outcome'], string> = {
  READY: 'Sẵn sàng đổi hãng',
  ACCOUNT_NOT_USABLE: 'Tài khoản chưa sẵn sàng tạo đơn',
  CARRIER_UNSUPPORTED: 'Hãng chưa hỗ trợ tạo đơn tự động',
  CARRIER_UNAVAILABLE: 'Hãng tạm thời không khả dụng',
};

export const CARRIER_LABELS: Record<ShipmentCarrierSwitchPlan['carrier_code'], string> = {
  GHN: 'Giao Hàng Nhanh (GHN)',
  GHTK: 'Giao Hàng Tiết Kiệm (GHTK)',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

const PLAN_KEYS = [
  'shipment_id',
  'shipment_version',
  'carrier_account_id',
  'carrier_code',
  'status',
  'stage',
  'switchable',
  'blocked_reason',
  'accounts',
];

const ACCOUNT_KEYS = ['account_id', 'carrier_code', 'outcome'];

function isSwitchAccount(v: unknown): v is ShipmentCarrierSwitchAccount {
  return (
    isObject(v) &&
    closed(v, ACCOUNT_KEYS) &&
    isUuid(v.account_id) &&
    oneOf(CARRIERS, v.carrier_code) &&
    oneOf(ACCOUNT_OUTCOMES, v.outcome)
  );
}

export function isCarrierSwitchPlan(v: unknown): v is ShipmentCarrierSwitchPlan {
  if (!isObject(v) || !closed(v, PLAN_KEYS)) return false;
  if (
    !isUuid(v.shipment_id) ||
    !isVnd(v.shipment_version, 1) ||
    !isUuid(v.carrier_account_id) ||
    !oneOf(CARRIERS, v.carrier_code) ||
    !oneOf(SHIPMENT_STATUSES, v.status) ||
    !oneOf(SWITCH_STAGES, v.stage) ||
    typeof v.switchable !== 'boolean' ||
    !Array.isArray(v.accounts) ||
    !v.accounts.every(isSwitchAccount)
  ) {
    return false;
  }

  const accounts = v.accounts as ShipmentCarrierSwitchAccount[];
  const hasReady = accounts.some((a) => a.outcome === 'READY');

  if (v.switchable) {
    return v.blocked_reason === null && v.stage === 'BEFORE_PICKUP' && hasReady;
  }
  if (!oneOf(BLOCKED_REASONS, v.blocked_reason)) return false;
  if (v.stage === 'CLOSED' && v.blocked_reason !== 'SHIPMENT_CLOSED') return false;
  if (v.stage === 'AFTER_PICKUP' && v.blocked_reason !== 'AFTER_PICKUP') return false;
  return true;
}

export interface DecodedCarrierSwitch {
  plan: ShipmentCarrierSwitchPlan;
  correlationId: string;
}

export function decodeCarrierSwitchPlan(body: unknown): DecodedCarrierSwitch | null {
  if (
    !isObject(body) ||
    !closed(body, ['data', 'meta']) ||
    !isObject(body.meta) ||
    !closed(body.meta, ['correlation_id']) ||
    typeof body.meta.correlation_id !== 'string' ||
    body.meta.correlation_id.trim() === ''
  ) {
    return null;
  }
  if (!isCarrierSwitchPlan(body.data)) return null;
  return { plan: body.data, correlationId: body.meta.correlation_id };
}

const metaId = (body: unknown) =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

export interface CarrierSwitchQuery {
  shipmentId: string;
  attempt: number;
}

export type CarrierSwitchLoadResult =
  | { status: 'ok'; plan: ShipmentCarrierSwitchPlan; correlationId: string }
  | { status: 'not-found'; correlationId: string };

export async function loadCarrierSwitchPlan(
  token: string,
  query: CarrierSwitchQuery,
  signal: AbortSignal
): Promise<CarrierSwitchLoadResult> {
  const path = `/api/v1/shipments/${encodeURIComponent(query.shipmentId)}/carrier-switch`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CodLedgerApiError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  if (response.status === 404) {
    const body: unknown = await response.json().catch(() => null);
    return {
      status: 'not-found',
      correlationId: metaId(body) || header || clientRequestId(),
    };
  }

  if (response.status !== 200) {
    let kind: 'session' | 'stale-session' | 'forbidden' | 'validation' | 'unavailable' =
      'unavailable';
    if (response.status === 401) {
      kind = storedSessionToken() === token ? 'session' : 'stale-session';
    } else if (response.status === 403) {
      kind = 'forbidden';
    } else if (response.status === 400) {
      kind = 'validation';
    }
    const fallback = header || clientRequestId();
    const details = response.json().then(metaId, () => null);
    throw new CodLedgerApiError(
      kind,
      fallback,
      details.then((id) => id ?? fallback)
    );
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = metaId(body) || header || clientRequestId();
  const decoded = decodeCarrierSwitchPlan(body);
  if (!decoded) throw new CodLedgerApiError('unavailable', correlationId);
  return { status: 'ok', plan: decoded.plan, correlationId: decoded.correlationId };
}
