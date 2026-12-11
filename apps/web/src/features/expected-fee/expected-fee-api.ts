import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type ShipmentExpectedFee = components['schemas']['ShipmentExpectedFee'];
export type ExpectedFeeComponent = ShipmentExpectedFee['components'][number];
export type ExpectedFeeReason = ShipmentExpectedFee['reasons'][number];
export type RateVersionStatus = NonNullable<ShipmentExpectedFee['rate_version_status']>;
export type CarrierCode = components['schemas']['CarrierCode'];
export type RateZone = components['schemas']['RateZone'];

export interface ExpectedFeeResultData {
  fee: ShipmentExpectedFee;
  evaluatedAt: string;
}

export type ExpectedFeeApiResult =
  | { ok: true; data: ExpectedFeeResultData; correlationId: string | null }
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
const STATUSES = new Set<string>(['CALCULATED', 'DATA_INCOMPLETE', 'NO_RATE', 'RATE_AMBIGUOUS']);
const REASONS = new Set<string>([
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
  'ZONE_UNRESOLVED',
  'ZONE_NOT_PRICED',
  'ABOVE_LAST_BRACKET',
  'AMOUNT_OUT_OF_RANGE',
]);
const ROUTE_TYPES = new Set<string>(['INTRA_PROVINCE', 'INTER_PROVINCE']);
const WEIGHT_BASES = new Set<string>(['CARRIER_CHARGED', 'SHOP_DECLARED', 'VOLUMETRIC']);
const RATE_VERSION_STATUSES = new Set<string>([
  'APPLIED',
  'NOT_GRANTED',
  'SERVICE_UNRESOLVED',
  'SERVICE_AMBIGUOUS',
  'UNCOVERED',
]);
const ZONES = new Set<string>([
  'INTRA_PROVINCE',
  'INTRA_REGION',
  'ADJACENT_REGION',
  'INTER_REGION',
  'SPECIAL',
]);
const VAT_ROUNDINGS = new Set<string>(['HALF_UP', 'UP', 'DOWN']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isIsoDate = (v: unknown): v is string => typeof v === 'string' && DATE_RE.test(v);
const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));

function decodeComponent(raw: unknown): ExpectedFeeComponent {
  if (!isObject(raw)) throw new Error('invalid component');
  if (raw.code === 'VAT') {
    if (
      !closed(raw, ['code', 'amount', 'vat_rate_bps', 'prices_include_vat', 'vat_rounding']) ||
      !isNonNegInt(raw.amount) ||
      !isNonNegInt(raw.vat_rate_bps) ||
      typeof raw.prices_include_vat !== 'boolean' ||
      typeof raw.vat_rounding !== 'string' ||
      !VAT_ROUNDINGS.has(raw.vat_rounding)
    ) {
      throw new Error('invalid VAT component');
    }
    return {
      code: 'VAT',
      amount: raw.amount,
      vat_rate_bps: raw.vat_rate_bps,
      prices_include_vat: raw.prices_include_vat,
      vat_rounding: raw.vat_rounding as 'HALF_UP' | 'UP' | 'DOWN',
    };
  }

  if (raw.code === 'BASE_FREIGHT' && 'tier' in raw) {
    if (
      !closed(raw, ['code', 'amount', 'tier']) ||
      !isNonNegInt(raw.amount) ||
      !isObject(raw.tier) ||
      !closed(raw.tier, [
        'weight_from_g',
        'weight_to_g',
        'base_fee',
        'step_fee',
        'step_weight_g',
        'steps',
      ]) ||
      !isNonNegInt(raw.tier.weight_from_g) ||
      !isPosInt(raw.tier.weight_to_g) ||
      !isNonNegInt(raw.tier.base_fee) ||
      !isNonNegInt(raw.tier.step_fee) ||
      !isNonNegInt(raw.tier.step_weight_g) ||
      !isNonNegInt(raw.tier.steps)
    ) {
      throw new Error('invalid card BASE_FREIGHT component');
    }
    return {
      code: 'BASE_FREIGHT',
      amount: raw.amount,
      tier: {
        weight_from_g: raw.tier.weight_from_g,
        weight_to_g: raw.tier.weight_to_g,
        base_fee: raw.tier.base_fee,
        step_fee: raw.tier.step_fee,
        step_weight_g: raw.tier.step_weight_g,
        steps: raw.tier.steps,
      },
    };
  }

  if (raw.code === 'BASE_FREIGHT' && 'bracket' in raw) {
    if (
      !closed(raw, ['code', 'amount', 'price_vnd', 'rounded_g', 'bracket', 'extra_steps']) ||
      !isNonNegInt(raw.amount) ||
      !isNonNegInt(raw.price_vnd) ||
      !isPosInt(raw.rounded_g) ||
      !isObject(raw.bracket) ||
      !closed(raw.bracket, ['up_to_g', 'fee_vnd']) ||
      !isPosInt(raw.bracket.up_to_g) ||
      !isNonNegInt(raw.bracket.fee_vnd)
    ) {
      throw new Error('invalid approved BASE_FREIGHT component');
    }
    let extraSteps: { step_g: number; fee_vnd: number; count: number } | null = null;
    if (raw.extra_steps !== null) {
      if (
        !isObject(raw.extra_steps) ||
        !closed(raw.extra_steps, ['step_g', 'fee_vnd', 'count']) ||
        !isPosInt(raw.extra_steps.step_g) ||
        !isNonNegInt(raw.extra_steps.fee_vnd) ||
        !isNonNegInt(raw.extra_steps.count)
      ) {
        throw new Error('invalid extra_steps');
      }
      extraSteps = {
        step_g: raw.extra_steps.step_g,
        fee_vnd: raw.extra_steps.fee_vnd,
        count: raw.extra_steps.count,
      };
    }
    return {
      code: 'BASE_FREIGHT',
      amount: raw.amount,
      price_vnd: raw.price_vnd,
      rounded_g: raw.rounded_g,
      bracket: {
        up_to_g: raw.bracket.up_to_g,
        fee_vnd: raw.bracket.fee_vnd,
      },
      extra_steps: extraSteps,
    };
  }

  throw new Error('unknown component');
}

const FEE_ALLOWED_KEYS = [
  'shipment_id',
  'carrier_code',
  'tracking_code',
  'status',
  'reasons',
  'authoritative',
  'rate_card',
  'route_type',
  'weight',
  'components',
  'uncovered_components',
  'expected_total',
  'rate_version_status',
  'rate_version',
];

export function decodeShipmentExpectedFee(raw: unknown): ShipmentExpectedFee {
  if (!isObject(raw) || !closed(raw, [...FEE_ALLOWED_KEYS])) {
    throw new Error('invalid expected fee object');
  }
  if (
    !isUuidString(raw.shipment_id) ||
    typeof raw.carrier_code !== 'string' ||
    !CARRIERS.has(raw.carrier_code) ||
    typeof raw.tracking_code !== 'string' ||
    raw.tracking_code.trim().length === 0 ||
    typeof raw.status !== 'string' ||
    !STATUSES.has(raw.status) ||
    !Array.isArray(raw.reasons) ||
    typeof raw.authoritative !== 'boolean' ||
    !Array.isArray(raw.components) ||
    !Array.isArray(raw.uncovered_components)
  ) {
    throw new Error('invalid expected fee core fields');
  }

  const reasons: ExpectedFeeReason[] = [];
  for (const r of raw.reasons) {
    if (typeof r !== 'string' || !REASONS.has(r)) throw new Error('invalid reason');
    reasons.push(r as ExpectedFeeReason);
  }

  const uncovered: string[] = [];
  for (const u of raw.uncovered_components) {
    if (typeof u !== 'string' || u.trim().length === 0) throw new Error('invalid uncovered');
    uncovered.push(u);
  }

  let rateCard: ShipmentExpectedFee['rate_card'] = null;
  if (raw.rate_card !== null) {
    if (
      !isObject(raw.rate_card) ||
      !closed(raw.rate_card, [
        'id',
        'version',
        'effective_from',
        'effective_to',
        'volumetric_divisor',
      ]) ||
      !isUuidString(raw.rate_card.id) ||
      !isPosInt(raw.rate_card.version) ||
      !isIsoDate(raw.rate_card.effective_from) ||
      (raw.rate_card.effective_to !== null && !isIsoDate(raw.rate_card.effective_to)) ||
      !isNonNegInt(raw.rate_card.volumetric_divisor)
    ) {
      throw new Error('invalid rate_card');
    }
    rateCard = {
      id: raw.rate_card.id,
      version: raw.rate_card.version,
      effective_from: raw.rate_card.effective_from,
      effective_to: raw.rate_card.effective_to,
      volumetric_divisor: raw.rate_card.volumetric_divisor,
    };
  }

  if (
    raw.route_type !== null &&
    (typeof raw.route_type !== 'string' || !ROUTE_TYPES.has(raw.route_type))
  ) {
    throw new Error('invalid route_type');
  }

  if (
    !isObject(raw.weight) ||
    !closed(raw.weight, [
      'basis',
      'chargeable_g',
      'carrier_charged_g',
      'declared_g',
      'volumetric_g',
    ]) ||
    (raw.weight.basis !== null &&
      (typeof raw.weight.basis !== 'string' || !WEIGHT_BASES.has(raw.weight.basis))) ||
    (raw.weight.chargeable_g !== null && !isPosInt(raw.weight.chargeable_g)) ||
    (raw.weight.carrier_charged_g !== null && !isPosInt(raw.weight.carrier_charged_g)) ||
    (raw.weight.declared_g !== null && !isPosInt(raw.weight.declared_g)) ||
    (raw.weight.volumetric_g !== null && !isPosInt(raw.weight.volumetric_g))
  ) {
    throw new Error('invalid weight');
  }

  const components = raw.components.map(decodeComponent);

  if (raw.expected_total !== null && !isNonNegInt(raw.expected_total)) {
    throw new Error('invalid expected_total');
  }
  // D8: only CALCULATED carries components and expected_total; non-CALCULATED must never be authoritative
  if (raw.status === 'CALCULATED') {
    if (raw.expected_total === null || components.length === 0) {
      throw new Error('calculated missing expected_total or components');
    }
    const componentSum = components.reduce((acc, c) => acc + BigInt(c.amount), 0n);
    if (componentSum !== BigInt(raw.expected_total)) {
      throw new Error('expected_total does not match sum of components');
    }
  } else if (raw.expected_total !== null || raw.authoritative || components.length > 0) {
    throw new Error('non-calculated cannot carry total, components, or authority');
  }

  let rateVersionStatus: RateVersionStatus | undefined;
  if (raw.rate_version_status !== undefined) {
    if (
      typeof raw.rate_version_status !== 'string' ||
      !RATE_VERSION_STATUSES.has(raw.rate_version_status)
    ) {
      throw new Error('invalid rate_version_status');
    }
    rateVersionStatus = raw.rate_version_status as RateVersionStatus;
  }

  let rateVersion: ShipmentExpectedFee['rate_version'];
  if (raw.rate_version !== undefined) {
    if (raw.rate_version === null) {
      rateVersion = null;
    } else {
      if (
        !isObject(raw.rate_version) ||
        !closed(raw.rate_version, [
          'id',
          'version',
          'service_code',
          'effective_from',
          'effective_to',
          'zone',
        ]) ||
        !isUuidString(raw.rate_version.id) ||
        !isPosInt(raw.rate_version.version) ||
        typeof raw.rate_version.service_code !== 'string' ||
        raw.rate_version.service_code.trim().length === 0 ||
        !isIsoDate(raw.rate_version.effective_from) ||
        (raw.rate_version.effective_to !== null && !isIsoDate(raw.rate_version.effective_to)) ||
        (raw.rate_version.zone !== null &&
          (typeof raw.rate_version.zone !== 'string' || !ZONES.has(raw.rate_version.zone)))
      ) {
        throw new Error('invalid rate_version');
      }
      rateVersion = {
        id: raw.rate_version.id,
        version: raw.rate_version.version,
        service_code: raw.rate_version.service_code,
        effective_from: raw.rate_version.effective_from,
        effective_to: raw.rate_version.effective_to,
        zone: raw.rate_version.zone as RateZone | null,
      };
    }
  }

  // D10: approved rate_version and foundation rate_card are never mixed
  if (rateVersion && rateCard !== null) {
    throw new Error('rate_version and rate_card cannot both be present');
  }
  if (rateVersionStatus === 'APPLIED' && !rateVersion) {
    throw new Error('APPLIED status requires rate_version');
  }
  if (rateVersionStatus && rateVersionStatus !== 'APPLIED' && rateVersion) {
    throw new Error('non-APPLIED status cannot include rate_version');
  }

  // D10/D14: authoritative requires APPLIED approved rate_version with resolved zone, no rate_card,
  // and approved-bracket BASE_FREIGHT + VAT components (never card-tier components)
  if (raw.authoritative) {
    const hasApprovedBase = components.some((c) => c.code === 'BASE_FREIGHT' && 'bracket' in c);
    const hasVat = components.some((c) => c.code === 'VAT');
    const hasCardTier = components.some((c) => c.code === 'BASE_FREIGHT' && 'tier' in c);
    if (
      rateVersionStatus !== 'APPLIED' ||
      !rateVersion ||
      rateVersion.zone === null ||
      rateCard !== null ||
      !hasApprovedBase ||
      !hasVat ||
      hasCardTier
    ) {
      throw new Error(
        'authoritative requires APPLIED rate_version with zone and approved BASE_FREIGHT + VAT'
      );
    }
  }

  const decoded: ShipmentExpectedFee = {
    shipment_id: raw.shipment_id,
    carrier_code: raw.carrier_code as CarrierCode,
    tracking_code: raw.tracking_code,
    status: raw.status as ShipmentExpectedFee['status'],
    reasons,
    authoritative: raw.authoritative,
    rate_card: rateCard,
    route_type: raw.route_type as ShipmentExpectedFee['route_type'],
    weight: {
      basis: raw.weight.basis as ShipmentExpectedFee['weight']['basis'],
      chargeable_g: raw.weight.chargeable_g,
      carrier_charged_g: raw.weight.carrier_charged_g,
      declared_g: raw.weight.declared_g,
      volumetric_g: raw.weight.volumetric_g,
    },
    components,
    uncovered_components: uncovered,
    expected_total: raw.expected_total,
  };
  if (rateVersionStatus !== undefined) decoded.rate_version_status = rateVersionStatus;
  if (rateVersion !== undefined) decoded.rate_version = rateVersion;
  return decoded;
}

export async function getShipmentExpectedFee(
  token: string,
  shipmentId: string,
  signal?: AbortSignal
): Promise<ExpectedFeeApiResult> {
  const url = `${API_BASE}/api/v1/shipments/${encodeURIComponent(shipmentId)}/expected-fee`;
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
      return {
        ok: false,
        kind: 'server',
        code: null,
        correlationId: null,
        retryable: true,
      };
    }

    if (response.ok) {
      if (
        !isObject(body) ||
        !closed(body, ['data', 'meta']) ||
        !isObject(body.meta) ||
        !closed(body.meta, ['correlation_id', 'evaluated_at']) ||
        typeof body.meta.correlation_id !== 'string' ||
        body.meta.correlation_id.trim().length === 0 ||
        !isIsoDateTime(body.meta.evaluated_at)
      ) {
        return {
          ok: false,
          kind: 'server',
          code: null,
          correlationId: null,
          retryable: false,
        };
      }
      try {
        return {
          ok: true,
          data: {
            fee: decodeShipmentExpectedFee(body.data),
            evaluatedAt: body.meta.evaluated_at,
          },
          correlationId: body.meta.correlation_id || null,
        };
      } catch {
        return {
          ok: false,
          kind: 'server',
          code: null,
          correlationId: body.meta.correlation_id || null,
          retryable: false,
        };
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
    return {
      ok: false,
      kind: 'network',
      code: null,
      correlationId: null,
      retryable: true,
    };
  }
}
