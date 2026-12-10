import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject } from '@/features/cod-ledger/cod-ledger-api';

export type CarrierCode = components['schemas']['CarrierCode'];
export type CarrierAddressLevelMapping = components['schemas']['CarrierAddressLevelMapping'];
export type CarrierAddressResolution = components['schemas']['CarrierAddressResolution'];

export type CarrierAddressApiResult =
  | { ok: true; data: CarrierAddressResolution; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; code: string | null; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const CANONICAL_CARRIERS: readonly CarrierCode[] = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'];
const REASONS = ['NO_EFFECTIVE_VERSION', 'CODE_NOT_MAPPED'] as const;
const LEVELS = ['PROVINCE', 'DISTRICT', 'WARD'] as const;
const DIGITS_1_TO_10_RE = /^[0-9]{1,10}$/;
const RFC3339_MS_RE =
  /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:[Zz]|[+-]\d{2}:\d{2})$/;

const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));

function isCarrierCode(v: unknown): v is CarrierCode {
  return typeof v === 'string' && (CANONICAL_CARRIERS as readonly string[]).includes(v);
}

function isReason(v: unknown): v is 'NO_EFFECTIVE_VERSION' | 'CODE_NOT_MAPPED' {
  return typeof v === 'string' && (REASONS as readonly string[]).includes(v);
}

function isLevel(v: unknown): v is 'PROVINCE' | 'DISTRICT' | 'WARD' {
  return typeof v === 'string' && (LEVELS as readonly string[]).includes(v);
}

export function validateAddressResolveInput(input: {
  carrierCode: string;
  provinceCode: string;
  districtCode?: string;
  wardCode?: string;
  at?: string;
}): string | null {
  if (!isCarrierCode(input.carrierCode)) {
    return 'Mã hãng phải là mã chuẩn (GHN, GHTK, VIETTEL_POST hoặc JT — không dùng bí danh cũ).';
  }
  if (!DIGITS_1_TO_10_RE.test(input.provinceCode)) {
    return 'Mã tỉnh/thành chuẩn GSO phải gồm 1–10 chữ số (giữ nguyên số 0 ở đầu).';
  }
  if (input.districtCode && !DIGITS_1_TO_10_RE.test(input.districtCode)) {
    return 'Mã quận/huyện chuẩn GSO phải gồm 1–10 chữ số.';
  }
  if (input.wardCode && !DIGITS_1_TO_10_RE.test(input.wardCode)) {
    return 'Mã phường/xã chuẩn GSO phải gồm 1–10 chữ số.';
  }
  if (input.at && (!RFC3339_MS_RE.test(input.at) || Number.isNaN(Date.parse(input.at)))) {
    return 'Mốc thời gian phải theo chuẩn RFC 3339 có múi giờ và tối đa đến mili-giây (VD: 2026-12-06T02:00:00Z).';
  }
  return null;
}

export function decodeLevelMapping(raw: unknown): CarrierAddressLevelMapping {
  if (
    !isObject(raw) ||
    !closed(raw, ['canonical_code', 'carrier_identifier']) ||
    typeof raw.canonical_code !== 'string' ||
    !DIGITS_1_TO_10_RE.test(raw.canonical_code) ||
    (raw.carrier_identifier !== null &&
      (typeof raw.carrier_identifier !== 'string' || raw.carrier_identifier.trim().length === 0))
  ) {
    throw new Error('invalid carrier address level mapping');
  }
  return {
    canonical_code: raw.canonical_code,
    carrier_identifier: raw.carrier_identifier,
  };
}

export function decodeCarrierAddressResolution(raw: unknown): CarrierAddressResolution {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'status',
      'reason',
      'unmapped_level',
      'carrier_code',
      'mapping_version',
      'effective_from',
      'effective_to',
      'source',
      'resolved_at',
      'province',
      'district',
      'ward',
    ]) ||
    (raw.status !== 'MAPPED' && raw.status !== 'NOT_MAPPED') ||
    !isCarrierCode(raw.carrier_code) ||
    !isIsoDateTime(raw.resolved_at)
  ) {
    throw new Error('invalid carrier address resolution');
  }

  const province = decodeLevelMapping(raw.province);
  const district = raw.district === null ? null : decodeLevelMapping(raw.district);
  const ward = raw.ward === null ? null : decodeLevelMapping(raw.ward);

  const mappingVersion =
    raw.mapping_version === null
      ? null
      : typeof raw.mapping_version === 'string' && raw.mapping_version.length > 0
        ? raw.mapping_version
        : undefined;
  const effectiveFrom =
    raw.effective_from === null
      ? null
      : isIsoDateTime(raw.effective_from)
        ? raw.effective_from
        : undefined;
  const effectiveTo =
    raw.effective_to === null
      ? null
      : isIsoDateTime(raw.effective_to)
        ? raw.effective_to
        : undefined;
  const source =
    raw.source === null
      ? null
      : typeof raw.source === 'string' && raw.source.length > 0
        ? raw.source
        : undefined;
  if (
    mappingVersion === undefined ||
    effectiveFrom === undefined ||
    effectiveTo === undefined ||
    source === undefined
  ) {
    throw new Error('invalid version metadata');
  }

  if (raw.status === 'MAPPED') {
    if (
      raw.reason !== null ||
      raw.unmapped_level !== null ||
      mappingVersion === null ||
      effectiveFrom === null ||
      province.carrier_identifier === null ||
      (district !== null && district.carrier_identifier === null) ||
      (ward !== null && ward.carrier_identifier === null)
    ) {
      throw new Error('invalid MAPPED carrier address resolution');
    }
    return {
      status: 'MAPPED',
      reason: null,
      unmapped_level: null,
      carrier_code: raw.carrier_code,
      mapping_version: mappingVersion,
      effective_from: effectiveFrom,
      effective_to: effectiveTo,
      source,
      resolved_at: raw.resolved_at,
      province,
      district,
      ward,
    };
  }

  if (!isReason(raw.reason)) {
    throw new Error('NOT_MAPPED requires a valid reason');
  }
  const unmappedLevel =
    raw.unmapped_level === null
      ? null
      : isLevel(raw.unmapped_level)
        ? raw.unmapped_level
        : undefined;
  if (unmappedLevel === undefined) {
    throw new Error('invalid unmapped_level');
  }
  if (raw.reason === 'CODE_NOT_MAPPED' && unmappedLevel === null) {
    throw new Error('CODE_NOT_MAPPED requires unmapped_level');
  }

  return {
    status: 'NOT_MAPPED',
    reason: raw.reason,
    unmapped_level: unmappedLevel,
    carrier_code: raw.carrier_code,
    mapping_version: mappingVersion,
    effective_from: effectiveFrom,
    effective_to: effectiveTo,
    source,
    resolved_at: raw.resolved_at,
    province,
    district,
    ward,
  };
}

export async function resolveCarrierAddress(
  token: string,
  input: {
    carrierCode: CarrierCode;
    provinceCode: string;
    districtCode?: string;
    wardCode?: string;
    at?: string;
  },
  signal?: AbortSignal
): Promise<CarrierAddressApiResult> {
  const qs = new URLSearchParams();
  qs.set('carrier_code', input.carrierCode);
  qs.set('province_code', input.provinceCode);
  if (input.districtCode) qs.set('district_code', input.districtCode);
  if (input.wardCode) qs.set('ward_code', input.wardCode);
  if (input.at) qs.set('at', input.at);

  const url = `${API_BASE}/api/v1/carrier-address-mappings/resolve?${qs.toString()}`;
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
      return { ok: false, kind: 'server', code: null, correlationId: null };
    }

    if (response.ok) {
      if (
        !isObject(body) ||
        !closed(body, ['data', 'meta']) ||
        !isObject(body.meta) ||
        !closed(body.meta, ['correlation_id']) ||
        typeof body.meta.correlation_id !== 'string'
      ) {
        return { ok: false, kind: 'server', code: null, correlationId: null };
      }
      const cid = body.meta.correlation_id.length > 0 ? body.meta.correlation_id : null;
      try {
        return { ok: true, data: decodeCarrierAddressResolution(body.data), correlationId: cid };
      } catch {
        return { ok: false, kind: 'server', code: null, correlationId: cid };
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
    if (response.status === 400) return { ok: false, kind: 'validation', code, correlationId };
    return { ok: false, kind: 'server', code, correlationId };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}
