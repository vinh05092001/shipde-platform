import { sessionFetch as fetch } from '@/lib/session-transport';
import type { FeeDiscrepancyReport } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  clientRequestId,
  closed,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const feeDiscrepanciesPath = (shipmentId: string) =>
  `/api/v1/shipments/${encodeURIComponent(shipmentId)}/fee-discrepancies`;

const CARRIER_CODES = new Set<string>(['GHN', 'GHTK', 'VTP', 'JT', 'SPX', 'BEST', 'NINJAVAN']);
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
const VAT_RULE_STATUSES = new Set<string>([
  'APPLIED',
  'NO_APPROVED_RATE',
  'RATE_VERSION_AMBIGUOUS',
]);
const VAT_ROUNDINGS = new Set<string>(['HALF_UP', 'UP', 'DOWN']);
const EXPECTED_FEE_STATUSES = new Set<string>([
  'CALCULATED',
  'DATA_INCOMPLETE',
  'NO_RATE',
  'RATE_AMBIGUOUS',
]);
const EXPECTED_FEE_REASONS = new Set<string>([
  'WEIGHT_MISSING',
  'DIMENSIONS_INVALID',
  'ROUTE_UNRESOLVED',
  'NO_RATE_CARD',
  'RATE_CARD_OVERLAP',
  'RATE_CARD_INVALID',
  'NO_TIER',
  'TIER_OVERLAP',
  'TIER_INVALID',
  'TOO_MANY_TIERS',
]);
const WEIGHT_BASES = new Set<string>(['CARRIER_CHARGED', 'SHOP_DECLARED', 'VOLUMETRIC']);
const FEE_COMPONENTS = new Set<string>([
  'FREIGHT',
  'SURCHARGE',
  'COD_FEE',
  'INSURANCE',
  'RETURN',
  'VAT',
]);
const OUTCOMES = new Set<string>(['MATCHED', 'OVERCHARGED', 'UNDERCHARGED', 'UNVERIFIABLE']);
const COMPONENT_REASONS = new Set<string>([
  'NOT_REPORTED',
  'EXPECTED_FEE_UNAVAILABLE',
  'NO_RULE',
  'NO_APPROVED_RATE',
  'RATE_VERSION_AMBIGUOUS',
  'VAT_BASE_INCOMPLETE',
]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type FeeDiscrepancyFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class FeeDiscrepancyError extends Error {
  readonly kind: FeeDiscrepancyFailureKind;
  readonly correlationId: string | null;

  constructor(kind: FeeDiscrepancyFailureKind, correlationId: string | null) {
    super(feeDiscrepancyErrorMessage(kind));
    this.name = 'FeeDiscrepancyError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function feeDiscrepancyErrorMessage(kind: FeeDiscrepancyFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Tài khoản không có đủ quyền kiểm toán và xem bảng giá hợp đồng.';
    case 'not-found':
      return 'Không tìm thấy vận đơn hoặc tài khoản hãng nằm ngoài phạm vi được cấp.';
    case 'validation':
      return 'Yêu cầu kiểm tra chênh lệch cước phí không hợp lệ.';
    case 'invalid':
      return 'Dữ liệu đối chiếu thành phần phí trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống đối chiếu cước phí tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

type LineItem = FeeDiscrepancyReport['lines'][number];
type ComponentItem = LineItem['components'][number];

function decodeComponent(raw: unknown): ComponentItem {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'component',
      'charged_vnd',
      'expected_vnd',
      'difference_vnd',
      'outcome',
      'reason',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    typeof raw.component !== 'string' ||
    !FEE_COMPONENTS.has(raw.component) ||
    !(raw.charged_vnd === null || isVnd(raw.charged_vnd, 0)) ||
    !(raw.expected_vnd === null || isVnd(raw.expected_vnd, 0)) ||
    !(raw.difference_vnd === null || isVnd(raw.difference_vnd)) ||
    typeof raw.outcome !== 'string' ||
    !OUTCOMES.has(raw.outcome) ||
    !(raw.reason === null || (typeof raw.reason === 'string' && COMPONENT_REASONS.has(raw.reason)))
  ) {
    throw new Error('invalid');
  }

  if (raw.outcome === 'UNVERIFIABLE') {
    if (raw.difference_vnd !== null || raw.reason === null) throw new Error('invalid');
  } else {
    if (
      raw.charged_vnd === null ||
      raw.expected_vnd === null ||
      raw.difference_vnd === null ||
      raw.reason !== null
    ) {
      throw new Error('invalid');
    }
    const diff = raw.charged_vnd - raw.expected_vnd;
    if (raw.difference_vnd !== diff) throw new Error('invalid');
    if (raw.outcome === 'MATCHED' && diff !== 0) throw new Error('invalid');
    if (raw.outcome === 'OVERCHARGED' && diff <= 0) throw new Error('invalid');
    if (raw.outcome === 'UNDERCHARGED' && diff >= 0) throw new Error('invalid');
  }

  return {
    component: raw.component as ComponentItem['component'],
    charged_vnd: raw.charged_vnd,
    expected_vnd: raw.expected_vnd,
    difference_vnd: raw.difference_vnd,
    outcome: raw.outcome as ComponentItem['outcome'],
    reason: raw.reason as ComponentItem['reason'],
  };
}

function decodeLine(raw: unknown): LineItem {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'import_id',
      'import_revision',
      'row_number',
      'batch_ref',
      'reported_on',
      'charged_weight_g',
      'expected_fee',
      'components',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.import_id) ||
    !isVnd(raw.import_revision, 1) ||
    !isVnd(raw.row_number, 1) ||
    !(raw.batch_ref === null || typeof raw.batch_ref === 'string') ||
    !(
      raw.reported_on === null ||
      (typeof raw.reported_on === 'string' && DATE_RE.test(raw.reported_on))
    ) ||
    !(raw.charged_weight_g === null || isVnd(raw.charged_weight_g, 0)) ||
    !isObject(raw.expected_fee) ||
    !Array.isArray(raw.components) ||
    raw.components.length !== 6
  ) {
    throw new Error('invalid');
  }

  const ef = raw.expected_fee;
  if (!closed(ef, ['status', 'reasons', 'weight_basis', 'chargeable_g'])) {
    throw new Error('invalid');
  }
  if (
    typeof ef.status !== 'string' ||
    !EXPECTED_FEE_STATUSES.has(ef.status) ||
    !Array.isArray(ef.reasons) ||
    !(
      ef.weight_basis === null ||
      (typeof ef.weight_basis === 'string' && WEIGHT_BASES.has(ef.weight_basis))
    ) ||
    !(ef.chargeable_g === null || isVnd(ef.chargeable_g, 1))
  ) {
    throw new Error('invalid');
  }
  const reasons: LineItem['expected_fee']['reasons'] = [];
  for (const r of ef.reasons) {
    if (typeof r !== 'string' || !EXPECTED_FEE_REASONS.has(r)) throw new Error('invalid');
    reasons.push(r as LineItem['expected_fee']['reasons'][number]);
  }

  return {
    import_id: raw.import_id,
    import_revision: raw.import_revision,
    row_number: raw.row_number,
    batch_ref: raw.batch_ref,
    reported_on: raw.reported_on,
    charged_weight_g: raw.charged_weight_g,
    expected_fee: {
      status: ef.status as LineItem['expected_fee']['status'],
      reasons,
      weight_basis: ef.weight_basis as LineItem['expected_fee']['weight_basis'],
      chargeable_g: ef.chargeable_g,
    },
    components: raw.components.map(decodeComponent),
  };
}

export function decodeFeeDiscrepancyReport(raw: unknown): FeeDiscrepancyReport {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'shipment_id',
      'carrier_code',
      'tracking_code',
      'shipment_status',
      'authoritative',
      'vat_rule',
      'lines',
      'lines_truncated',
      'counts',
      'suspected_overcharge_vnd',
      'suspected_undercharge_vnd',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.shipment_id) ||
    typeof raw.carrier_code !== 'string' ||
    !CARRIER_CODES.has(raw.carrier_code) ||
    typeof raw.tracking_code !== 'string' ||
    typeof raw.shipment_status !== 'string' ||
    !SHIPMENT_STATUSES.has(raw.shipment_status) ||
    raw.authoritative !== false ||
    !isObject(raw.vat_rule) ||
    !Array.isArray(raw.lines) ||
    raw.lines.length > 50 ||
    typeof raw.lines_truncated !== 'boolean' ||
    !isObject(raw.counts) ||
    !isVnd(raw.suspected_overcharge_vnd, 0) ||
    !isVnd(raw.suspected_undercharge_vnd, 0)
  ) {
    throw new Error('invalid');
  }

  const vr = raw.vat_rule;
  if (!closed(vr, ['status', 'vat_rate_bps', 'prices_include_vat', 'vat_rounding'])) {
    throw new Error('invalid');
  }
  if (typeof vr.status !== 'string' || !VAT_RULE_STATUSES.has(vr.status)) {
    throw new Error('invalid');
  }
  if (vr.status === 'APPLIED') {
    if (
      !isVnd(vr.vat_rate_bps, 0) ||
      vr.vat_rate_bps > 10000 ||
      typeof vr.prices_include_vat !== 'boolean' ||
      typeof vr.vat_rounding !== 'string' ||
      !VAT_ROUNDINGS.has(vr.vat_rounding)
    ) {
      throw new Error('invalid');
    }
  } else if (
    vr.vat_rate_bps !== null ||
    vr.prices_include_vat !== null ||
    vr.vat_rounding !== null
  ) {
    throw new Error('invalid');
  }

  const counts = raw.counts;
  if (!closed(counts, ['MATCHED', 'OVERCHARGED', 'UNDERCHARGED', 'UNVERIFIABLE'])) {
    throw new Error('invalid');
  }
  if (
    !isVnd(counts.MATCHED, 0) ||
    !isVnd(counts.OVERCHARGED, 0) ||
    !isVnd(counts.UNDERCHARGED, 0) ||
    !isVnd(counts.UNVERIFIABLE, 0)
  ) {
    throw new Error('invalid');
  }

  return {
    shipment_id: raw.shipment_id,
    carrier_code: raw.carrier_code as FeeDiscrepancyReport['carrier_code'],
    tracking_code: raw.tracking_code,
    shipment_status: raw.shipment_status as FeeDiscrepancyReport['shipment_status'],
    authoritative: false,
    vat_rule: {
      status: vr.status as FeeDiscrepancyReport['vat_rule']['status'],
      vat_rate_bps: vr.vat_rate_bps as number | null,
      prices_include_vat: vr.prices_include_vat as boolean | null,
      vat_rounding: vr.vat_rounding as FeeDiscrepancyReport['vat_rule']['vat_rounding'],
    },
    lines: raw.lines.map(decodeLine),
    lines_truncated: raw.lines_truncated,
    counts: {
      MATCHED: counts.MATCHED,
      OVERCHARGED: counts.OVERCHARGED,
      UNDERCHARGED: counts.UNDERCHARGED,
      UNVERIFIABLE: counts.UNVERIFIABLE,
    },
    suspected_overcharge_vnd: raw.suspected_overcharge_vnd,
    suspected_undercharge_vnd: raw.suspected_undercharge_vnd,
  };
}

function readEnvelopeMeta(body: unknown): { correlationId: string | null; code: string | null } {
  if (!isObject(body)) return { correlationId: null, code: null };
  const correlationId =
    isObject(body.meta) && typeof body.meta.correlation_id === 'string'
      ? body.meta.correlation_id
      : null;
  const code = isObject(body.error) && typeof body.error.code === 'string' ? body.error.code : null;
  return { correlationId, code };
}

export async function fetchShipmentFeeDiscrepancies(
  shipmentId: string,
  signal?: AbortSignal
): Promise<{ report: FeeDiscrepancyReport; correlationId: string; evaluatedAt: string }> {
  const token = storedSessionToken();
  if (!token) throw new FeeDiscrepancyError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${feeDiscrepanciesPath(shipmentId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Correlation-Id': requestId,
      },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new FeeDiscrepancyError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) {
    const { correlationId, code } = readEnvelopeMeta(body);
    const cid = correlationId || requestId;
    if (res.status === 401) {
      throw new FeeDiscrepancyError(code === 'SESSION_INVALID' ? 'stale-session' : 'session', cid);
    }
    if (res.status === 403) throw new FeeDiscrepancyError('forbidden', cid);
    if (res.status === 404) throw new FeeDiscrepancyError('not-found', cid);
    if (res.status === 400) throw new FeeDiscrepancyError('validation', cid);
    throw new FeeDiscrepancyError('unavailable', cid);
  }

  if (!isObject(body)) throw new FeeDiscrepancyError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || !closed(body.meta, ['correlation_id', 'evaluated_at'])) {
      throw new Error('invalid');
    }
    if (
      typeof body.meta.correlation_id !== 'string' ||
      !body.meta.correlation_id.trim() ||
      typeof body.meta.evaluated_at !== 'string'
    ) {
      throw new Error('invalid');
    }
    return {
      report: decodeFeeDiscrepancyReport(body.data),
      correlationId: body.meta.correlation_id,
      evaluatedAt: body.meta.evaluated_at,
    };
  } catch {
    throw new FeeDiscrepancyError('invalid', requestId);
  }
}
