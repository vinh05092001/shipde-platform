import { sessionFetch as fetch } from '@/lib/session-transport';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { type CapabilityOff, capabilityOffOf } from '@/features/shop-entitlements/capability-off';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const STRICT_INT_RE = /^(?:0|[1-9]\d*)$/;

export const ROUTING_STRATEGIES = ['CHEAPEST', 'FASTEST', 'BALANCED'] as const;
export type RoutingStrategy = (typeof ROUTING_STRATEGIES)[number];

export type StrategyChoice = 'SHOP_AUTO' | RoutingStrategy;

export const STRATEGY_LABELS: Record<RoutingStrategy, string> = {
  CHEAPEST: 'Rẻ nhất (CHEAPEST)',
  FASTEST: 'Nhanh nhất (FASTEST)',
  BALANCED: 'Cân bằng (BALANCED)',
};

export const DECISION_SOURCES = ['POLICY', 'FALLBACK', 'OVERRIDE', 'NONE'] as const;
export type DecisionSource = (typeof DECISION_SOURCES)[number];

export const DECISION_SOURCE_LABELS: Record<DecisionSource, string> = {
  POLICY: 'Chọn theo chính sách ưu tiên',
  FALLBACK: 'Dự phòng tất định (không có tuyến đạt huy hiệu)',
  OVERRIDE: 'Ghi đè thủ công từ điều phối viên',
  NONE: 'Không có tuyến khả dụng',
};

export interface RoutingAddress {
  province_code: string;
  district_code: string;
  ward_code: string;
}

export interface RoutingParcel {
  weight_gram: number;
  declared_value_vnd: number;
  length_cm?: number;
  width_cm?: number;
  height_cm?: number;
}

export interface RoutingOverrideInput {
  carrier_account_id: string;
  service_code: string;
}

export interface RoutingDecisionRequestPayload {
  origin: RoutingAddress;
  destination: RoutingAddress;
  parcel: RoutingParcel;
  cod_amount_vnd: number;
  strategy?: RoutingStrategy;
  override?: RoutingOverrideInput | null;
}

export interface RoutingDecisionDraft {
  originProvince: string;
  originDistrict: string;
  originWard: string;
  destProvince: string;
  destDistrict: string;
  destWard: string;
  weightGram: string;
  declaredValueVnd: string;
  codAmountVnd: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  strategyChoice: StrategyChoice;
  overrideAccountId: string;
  overrideServiceCode: string;
}

export interface ComparedRoutingOption {
  carrier_account_id: string;
  carrier_code: string;
  service_code: string;
  total_fee_vnd: number;
  sla_days: { min_days: number; max_days: number } | null;
  expires_at: string | null;
  balanced_score: number | null;
  badges: RoutingStrategy[];
  historical_performance: null;
}

export interface RoutingOverrideOutcome {
  carrier_account_id: string;
  service_code: string;
  status: 'APPLIED' | 'REJECTED';
  reason_code: 'OPTION_NOT_ELIGIBLE' | null;
}

export interface RoutingPolicyUsed {
  source: 'REQUEST' | 'SHOP';
  version: number | null;
}

export interface RoutingWeightsUsed {
  id: string | null;
  version: number;
  source: 'DEFAULT' | 'SHOP';
  cost_weight: number;
  speed_weight: number;
  reliability_weight: number;
  reliability_applied: false;
}

export interface RoutingDecisionData {
  truncated: boolean;
  compared_at: string;
  result_count: number;
  decision: {
    strategy: RoutingStrategy;
    source: DecisionSource;
    selected: ComparedRoutingOption | null;
    fallback: ComparedRoutingOption[];
    override: RoutingOverrideOutcome | null;
    reason_code: 'NO_ELIGIBLE_OPTION' | 'NO_BADGE_HOLDER' | null;
    policy: RoutingPolicyUsed;
    weights: RoutingWeightsUsed;
  };
}

export type RoutingDecisionResult =
  | { kind: 'ok'; data: RoutingDecisionData; correlationId: string | null }
  | { kind: 'unauthorized'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'capability_off'; capability: CapabilityOff; correlationId: string | null }
  | { kind: 'auto_routing_disabled'; correlationId: string | null }
  | { kind: 'validation'; correlationId: string | null }
  | { kind: 'unavailable'; correlationId: string | null };

const OPTION_KEYS = [
  'carrier_account_id',
  'carrier_code',
  'service_code',
  'total_fee_vnd',
  'sla_days',
  'expires_at',
  'balanced_score',
  'badges',
  'historical_performance',
] as const;

const DECISION_KEYS = [
  'strategy',
  'source',
  'selected',
  'fallback',
  'override',
  'reason_code',
  'policy',
  'weights',
] as const;

const OVERRIDE_KEYS = ['carrier_account_id', 'service_code', 'status', 'reason_code'] as const;
const POLICY_KEYS = ['source', 'version'] as const;
const WEIGHTS_KEYS = [
  'id',
  'version',
  'source',
  'cost_weight',
  'speed_weight',
  'reliability_weight',
  'reliability_applied',
] as const;

function parseStrictInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!STRICT_INT_RE.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

export function validateRoutingDecisionDraft(
  draft: RoutingDecisionDraft
):
  | { ok: true; payload: RoutingDecisionRequestPayload }
  | { ok: false; errors: string[]; fields: (keyof RoutingDecisionDraft)[] } {
  const errors: string[] = [];
  /** The draft fields behind `errors`, in form order, so the form can mark and focus them. */
  const fields: (keyof RoutingDecisionDraft)[] = [];
  const badCodes = (keys: (keyof RoutingDecisionDraft)[]) => {
    const bad = keys.filter((key) => !CODE_RE.test(String(draft[key]).trim()));
    fields.push(...bad);
    return bad.length > 0;
  };

  const origin = {
    province_code: draft.originProvince.trim(),
    district_code: draft.originDistrict.trim(),
    ward_code: draft.originWard.trim(),
  };
  const destination = {
    province_code: draft.destProvince.trim(),
    district_code: draft.destDistrict.trim(),
    ward_code: draft.destWard.trim(),
  };

  if (badCodes(['originProvince', 'originDistrict', 'originWard'])) {
    errors.push(
      'Mã địa chỉ lấy hàng (tỉnh/quận/phường) phải hợp lệ (1–32 ký tự chữ, số, _ hoặc -).'
    );
  }
  if (badCodes(['destProvince', 'destDistrict', 'destWard'])) {
    errors.push(
      'Mã địa chỉ giao hàng (tỉnh/quận/phường) phải hợp lệ (1–32 ký tự chữ, số, _ hoặc -).'
    );
  }

  const weightGram = parseStrictInt(draft.weightGram, 1, 1_000_000);
  if (weightGram === null) {
    fields.push('weightGram');
    errors.push('Cân nặng phải là số nguyên từ 1 đến 1.000.000 g.');
  }

  const declaredValueVnd = parseStrictInt(draft.declaredValueVnd, 0, 1_000_000_000_000);
  if (declaredValueVnd === null) {
    fields.push('declaredValueVnd');
    errors.push('Giá trị khai giá phải là số nguyên VND không âm.');
  }

  const codAmountVnd = parseStrictInt(draft.codAmountVnd, 0, 1_000_000_000_000);
  if (codAmountVnd === null) {
    fields.push('codAmountVnd');
    errors.push('Tiền thu hộ COD phải là số nguyên VND không âm.');
  }

  const parcel: RoutingParcel = {
    weight_gram: weightGram ?? 1,
    declared_value_vnd: declaredValueVnd ?? 0,
  };

  const dims = [draft.lengthCm.trim(), draft.widthCm.trim(), draft.heightCm.trim()];
  const filledDims = dims.filter((d) => d !== '').length;
  if (filledDims > 0 && filledDims < 3) {
    errors.push('Kích thước kiện hàng phải nhập đủ 3 chiều (Dài, Rộng, Cao) hoặc để trống cả 3.');
  } else if (filledDims === 3) {
    const l = parseStrictInt(dims[0], 1, 1_000);
    const w = parseStrictInt(dims[1], 1, 1_000);
    const h = parseStrictInt(dims[2], 1, 1_000);
    if (l === null || w === null || h === null) {
      errors.push('Mỗi chiều kích thước phải là số nguyên 1–1.000 cm.');
    } else {
      parcel.length_cm = l;
      parcel.width_cm = w;
      parcel.height_cm = h;
    }
  }

  const ovAcc = draft.overrideAccountId.trim();
  const ovSvc = draft.overrideServiceCode.trim();
  let override: RoutingOverrideInput | undefined;
  if (ovAcc !== '' || ovSvc !== '') {
    if (!isUuid(ovAcc) || !CODE_RE.test(ovSvc)) {
      if (!isUuid(ovAcc)) fields.push('overrideAccountId');
      if (!CODE_RE.test(ovSvc)) fields.push('overrideServiceCode');
      errors.push('Ghi đè thủ công cần đủ cả mã tài khoản hãng (UUID) và mã dịch vụ hợp lệ.');
    } else {
      override = { carrier_account_id: ovAcc.toLowerCase(), service_code: ovSvc };
    }
  }

  if (
    errors.length > 0 ||
    weightGram === null ||
    declaredValueVnd === null ||
    codAmountVnd === null
  ) {
    return { ok: false, errors, fields };
  }

  const payload: RoutingDecisionRequestPayload = {
    origin,
    destination,
    parcel,
    cod_amount_vnd: codAmountVnd,
  };
  if (draft.strategyChoice !== 'SHOP_AUTO') {
    payload.strategy = draft.strategyChoice;
  }
  if (override) {
    payload.override = override;
  }

  return { ok: true, payload };
}

function isSafeInt(v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}

function decodeOption(raw: unknown): ComparedRoutingOption | null {
  if (!isObject(raw) || !closed(raw, [...OPTION_KEYS])) return null;
  if (typeof raw.carrier_account_id !== 'string' || !isUuid(raw.carrier_account_id)) return null;
  if (typeof raw.carrier_code !== 'string' || raw.carrier_code.length === 0) return null;
  if (typeof raw.service_code !== 'string' || !CODE_RE.test(raw.service_code)) return null;
  if (!isSafeInt(raw.total_fee_vnd, 0)) return null;
  let slaDays: { min_days: number; max_days: number } | null = null;
  if (raw.sla_days !== null) {
    if (!isObject(raw.sla_days) || !closed(raw.sla_days, ['min_days', 'max_days'])) return null;
    if (!isSafeInt(raw.sla_days.min_days, 0) || !isSafeInt(raw.sla_days.max_days, 0)) return null;
    slaDays = { min_days: raw.sla_days.min_days, max_days: raw.sla_days.max_days };
  }
  if (raw.expires_at !== null && typeof raw.expires_at !== 'string') return null;
  if (raw.balanced_score !== null && !isSafeInt(raw.balanced_score, 0, 100)) return null;
  if (!Array.isArray(raw.badges)) return null;
  const badges: RoutingStrategy[] = [];
  for (const b of raw.badges) {
    if (typeof b !== 'string' || !(ROUTING_STRATEGIES as readonly string[]).includes(b))
      return null;
    badges.push(b as RoutingStrategy);
  }
  if (raw.historical_performance !== null) return null;

  return {
    carrier_account_id: raw.carrier_account_id,
    carrier_code: raw.carrier_code,
    service_code: raw.service_code,
    total_fee_vnd: raw.total_fee_vnd,
    sla_days: slaDays,
    expires_at: raw.expires_at,
    balanced_score: raw.balanced_score,
    badges,
    historical_performance: null,
  };
}

export function decodeRoutingDecisionEnvelope(
  body: unknown
): { data: RoutingDecisionData; correlationId: string | null } | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isObject(meta) || !closed(meta, ['correlation_id'])) return null;
  if (typeof meta.correlation_id !== 'string' || !SAFE_ID.test(meta.correlation_id)) return null;
  if (!isObject(data) || !closed(data, ['results', 'truncated', 'compared_at', 'decision'])) {
    return null;
  }
  if (!Array.isArray(data.results)) return null;
  if (typeof data.truncated !== 'boolean' || typeof data.compared_at !== 'string') return null;

  const dec = data.decision;
  if (!isObject(dec) || !closed(dec, [...DECISION_KEYS])) return null;
  if (
    typeof dec.strategy !== 'string' ||
    !(ROUTING_STRATEGIES as readonly string[]).includes(dec.strategy)
  ) {
    return null;
  }
  if (
    typeof dec.source !== 'string' ||
    !(DECISION_SOURCES as readonly string[]).includes(dec.source)
  ) {
    return null;
  }

  let selected: ComparedRoutingOption | null = null;
  if (dec.selected !== null) {
    selected = decodeOption(dec.selected);
    if (!selected) return null;
  }
  if (!Array.isArray(dec.fallback)) return null;
  const fallback: ComparedRoutingOption[] = [];
  for (const item of dec.fallback) {
    const opt = decodeOption(item);
    if (!opt) return null;
    fallback.push(opt);
  }

  let override: RoutingOverrideOutcome | null = null;
  if (dec.override !== null) {
    const ov = dec.override;
    if (!isObject(ov) || !closed(ov, [...OVERRIDE_KEYS])) return null;
    if (typeof ov.carrier_account_id !== 'string' || !isUuid(ov.carrier_account_id)) return null;
    if (typeof ov.service_code !== 'string' || !CODE_RE.test(ov.service_code)) return null;
    if (ov.status !== 'APPLIED' && ov.status !== 'REJECTED') return null;
    if (ov.reason_code !== null && ov.reason_code !== 'OPTION_NOT_ELIGIBLE') return null;
    override = {
      carrier_account_id: ov.carrier_account_id,
      service_code: ov.service_code,
      status: ov.status,
      reason_code: ov.reason_code,
    };
  }

  if (
    dec.reason_code !== null &&
    dec.reason_code !== 'NO_ELIGIBLE_OPTION' &&
    dec.reason_code !== 'NO_BADGE_HOLDER'
  ) {
    return null;
  }

  const pol = dec.policy;
  if (!isObject(pol) || !closed(pol, [...POLICY_KEYS])) return null;
  if (pol.source !== 'REQUEST' && pol.source !== 'SHOP') return null;
  if (pol.version !== null && !isSafeInt(pol.version, 0)) return null;

  const w = dec.weights;
  if (!isObject(w) || !closed(w, [...WEIGHTS_KEYS])) return null;
  if (w.id !== null && (typeof w.id !== 'string' || !isUuid(w.id))) return null;
  if (!isSafeInt(w.version, 0)) return null;
  if (w.source !== 'DEFAULT' && w.source !== 'SHOP') return null;
  if (
    !isSafeInt(w.cost_weight, 0, 100) ||
    !isSafeInt(w.speed_weight, 0, 100) ||
    !isSafeInt(w.reliability_weight, 0, 100)
  ) {
    return null;
  }
  if (w.reliability_applied !== false) return null;

  return {
    data: {
      truncated: data.truncated,
      compared_at: data.compared_at,
      result_count: data.results.length,
      decision: {
        strategy: dec.strategy as RoutingStrategy,
        source: dec.source as DecisionSource,
        selected,
        fallback,
        override,
        reason_code: dec.reason_code,
        policy: { source: pol.source, version: pol.version },
        weights: {
          id: w.id,
          version: w.version,
          source: w.source,
          cost_weight: w.cost_weight,
          speed_weight: w.speed_weight,
          reliability_weight: w.reliability_weight,
          reliability_applied: false,
        },
      },
    },
    correlationId: meta.correlation_id,
  };
}

function readCorrelation(response: Response, body: unknown): string | null {
  if (isObject(body) && isObject(body.meta)) {
    const corr = body.meta.correlation_id;
    if (typeof corr === 'string' && SAFE_ID.test(corr)) return corr;
  }
  const header = response.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

export async function runRoutingDecision(
  token: string,
  payload: RoutingDecisionRequestPayload
): Promise<RoutingDecisionResult> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/shipping-options/routing-decision`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return { kind: 'unavailable', correlationId: null };
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = readCorrelation(response, body);

  if (response.status === 401) return { kind: 'unauthorized', correlationId };
  if (response.status === 403) {
    // FEAT-ADM-06 (QA 10/12 N1): AUTO_ROUTING switched off by the platform is not a role refusal.
    const capability = capabilityOffOf(body);
    if (capability) return { kind: 'capability_off', capability, correlationId };
    return { kind: 'forbidden', correlationId };
  }
  if (response.status === 409) {
    if (isObject(body) && isObject(body.error) && body.error.code === 'AUTO_ROUTING_DISABLED') {
      return { kind: 'auto_routing_disabled', correlationId };
    }
    return { kind: 'unavailable', correlationId };
  }
  if (response.status === 400) return { kind: 'validation', correlationId };
  if (response.status === 200) {
    const decoded = decodeRoutingDecisionEnvelope(body);
    if (decoded) return { kind: 'ok', data: decoded.data, correlationId: decoded.correlationId };
  }
  return { kind: 'unavailable', correlationId };
}
