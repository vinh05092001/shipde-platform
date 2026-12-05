import { callApi, correlationOf, isRecord, safeCorrelation, UUID } from './http';

/** D25: the fields of a getOrder answer the result row shows, exactly as served. */
export type OrderView = {
  id: string;
  source_system: string;
  source_order_code: string;
  recipient: { name: string; phone: string };
  address: { line1: string; province: string; district: string | null; ward: string | null };
  expected_cod_vnd: number;
  item_count: number;
  created_at: string;
  pii_masked: boolean;
};

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const str = (v: unknown): v is string => typeof v === 'string';
const optStr = (v: unknown): v is string | null => v === null || typeof v === 'string';

/**
 * D25: a getOrder 200 answer for the requested order, or null when it is off-contract. Only the
 * shown fields are checked, so an additive contract field does not hide the order.
 */
export function decodeOrderView(
  body: unknown,
  orderId: string
): { order: OrderView; correlationId: string } | null {
  if (!isRecord(body) || !isRecord(body.meta) || !isRecord(body.data)) return null;
  const correlationId = body.meta.correlation_id;
  const d = body.data;
  if (!safeCorrelation(correlationId) || d.id !== orderId) return null;
  const { recipient: r, address: a } = d;
  if (!isRecord(r) || !str(r.name) || !str(r.phone)) return null;
  if (!isRecord(a) || !str(a.line1) || !str(a.province)) return null;
  if (!optStr(a.district) || !optStr(a.ward)) return null;
  if (!str(d.source_system) || !str(d.source_order_code)) return null;
  if (!Number.isSafeInteger(d.expected_cod_vnd) || !Array.isArray(d.items)) return null;
  if (!str(d.created_at) || !ISO_TIME.test(d.created_at) || Number.isNaN(Date.parse(d.created_at)))
    return null;
  if (typeof d.pii_masked !== 'boolean') return null;
  return {
    order: {
      id: orderId,
      source_system: d.source_system,
      source_order_code: d.source_order_code,
      recipient: { name: r.name, phone: r.phone },
      address: { line1: a.line1, province: a.province, district: a.district, ward: a.ward },
      expected_cod_vnd: d.expected_cod_vnd as number,
      item_count: d.items.length,
      created_at: d.created_at,
      pii_masked: d.pii_masked,
    },
    correlationId,
  };
}

/** D25: why the order could not be shown (status 0 is a network failure or timeout). */
export type OrderFailure = 'expired' | 'forbidden' | 'not_found' | 'unavailable';

export class OrderViewError extends Error {
  constructor(
    readonly kind: OrderFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'OrderViewError';
  }
}

/** D25: the state an error answer stands for. */
export function orderFailureOf(status: number): OrderFailure {
  if (status === 401) return 'expired';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  return 'unavailable';
}

/** GET getOrder (D24) for a created or replayed row's order id. */
export async function getOrderView(
  token: string,
  orderId: string,
  onExpired: () => void,
  signal: AbortSignal
): Promise<{ order: OrderView; correlationId: string }> {
  if (!UUID.test(orderId)) throw new OrderViewError('not_found', null);
  const { status, body, res } = await callApi(
    `/api/v1/orders/${orderId}`,
    { token, method: 'GET' },
    onExpired,
    signal
  );
  const correlationId = correlationOf(body, res);
  if (status !== 200) throw new OrderViewError(orderFailureOf(status), correlationId);
  const decoded = decodeOrderView(body, orderId);
  if (!decoded) throw new OrderViewError('unavailable', correlationId);
  return decoded;
}
