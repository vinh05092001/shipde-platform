import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type CarrierCode = components['schemas']['CarrierCode'];
export type TrackingCanonicalStatus = components['schemas']['TrackingCanonicalStatus'];
export type TrackingStatusResolution = components['schemas']['TrackingStatusResolution'];
export type TrackingStatusMappingEntry = components['schemas']['TrackingStatusMappingEntry'];
export type TrackingStatusMappingVersionPublishRequest =
  components['schemas']['TrackingStatusMappingVersionPublishRequest'];
export type TrackingStatusMappingVersionPublished =
  components['schemas']['TrackingStatusMappingVersionPublished'];
export type TrackingUnmappedStatus = components['schemas']['TrackingUnmappedStatus'];

export interface UnmappedStatusPage {
  items: TrackingUnmappedStatus[];
  carrierCode: CarrierCode | null;
  page: number;
  pageSize: number;
  total: number;
}

export type TrackingMappingApiResult<T> =
  | { ok: true; data: T; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; code: string | null; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'conflict' | 'too_large' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const CANONICAL_CARRIERS: readonly ('GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT')[] = [
  'GHN',
  'GHTK',
  'VIETTEL_POST',
  'JT',
];

export const TRACKING_CANONICAL_STATUSES: readonly TrackingCanonicalStatus[] = [
  'READY_TO_PICK',
  'PICKING',
  'PICKED',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'DELIVERY_FAILED',
  'RETURNING',
  'RETURNED',
  'CANCELLED',
  'LOST',
  'DAMAGED',
];

const UNMAPPED_REASONS = ['NO_EFFECTIVE_VERSION', 'RAW_STATUS_NOT_MAPPED'] as const;

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

function isCarrierCode(v: unknown): v is CarrierCode {
  return typeof v === 'string' && (CANONICAL_CARRIERS as readonly string[]).includes(v);
}

function isTrackingCanonicalStatus(v: unknown): v is TrackingCanonicalStatus {
  return typeof v === 'string' && (TRACKING_CANONICAL_STATUSES as readonly string[]).includes(v);
}

function isUnmappedReason(v: unknown): v is 'NO_EFFECTIVE_VERSION' | 'RAW_STATUS_NOT_MAPPED' {
  return typeof v === 'string' && (UNMAPPED_REASONS as readonly string[]).includes(v);
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

/** The field a rejected publish input points at; `entry` is the row index for entry problems. */
export type PublishInputProblem = {
  field: 'carrier_code' | 'version' | 'source' | 'evidence_ref' | 'effective_from' | 'entries';
  message: string;
  entry?: number;
  part?: 'raw_status' | 'canonical_status';
};

export function validatePublishInput(
  input: TrackingStatusMappingVersionPublishRequest
): string | null {
  return publishInputProblem(input)?.message ?? null;
}

export function publishInputProblem(
  input: TrackingStatusMappingVersionPublishRequest
): PublishInputProblem | null {
  if (!isCarrierCode(input.carrier_code)) {
    return {
      field: 'carrier_code',
      message: 'Mã hãng vận chuyển phải là mã chuẩn (GHN, GHTK, VIETTEL_POST hoặc JT).',
    };
  }
  const versionLen = codePointLength(input.version);
  if (!input.version.trim() || versionLen < 1 || versionLen > 40 || hasControlChar(input.version)) {
    return {
      field: 'version',
      message: 'Nhãn phiên bản phải từ 1–40 ký tự, không để trống và không chứa ký tự điều khiển.',
    };
  }
  const sourceLen = codePointLength(input.source);
  if (!input.source.trim() || sourceLen < 1 || sourceLen > 200 || hasControlChar(input.source)) {
    return { field: 'source', message: 'Nguồn ánh xạ (source) phải từ 1–200 ký tự hợp lệ.' };
  }
  const evidenceLen = codePointLength(input.evidence_ref);
  if (
    !input.evidence_ref.trim() ||
    evidenceLen < 1 ||
    evidenceLen > 200 ||
    hasControlChar(input.evidence_ref)
  ) {
    return {
      field: 'evidence_ref',
      message: 'Tham chiếu bằng chứng (evidence_ref) phải từ 1–200 ký tự hợp lệ.',
    };
  }
  if (input.effective_from !== undefined && !isIsoDateTime(input.effective_from)) {
    return {
      field: 'effective_from',
      message:
        'Thời điểm hiệu lực (effective_from) phải theo định dạng RFC 3339 (ví dụ 2026-12-07T00:00:00Z).',
    };
  }
  if (!Array.isArray(input.entries) || input.entries.length < 1 || input.entries.length > 500) {
    return { field: 'entries', message: 'Cần từ 1 đến 500 dòng ánh xạ trạng thái.' };
  }
  const seenRaw = new Set<string>();
  for (const [index, entry] of input.entries.entries()) {
    const rawLen = codePointLength(entry.raw_status);
    if (
      !entry.raw_status.trim() ||
      rawLen < 1 ||
      rawLen > 100 ||
      hasControlChar(entry.raw_status)
    ) {
      return {
        field: 'entries',
        message: 'Mỗi raw_status phải từ 1–100 ký tự, không trống và không chứa ký tự điều khiển.',
        entry: index,
        part: 'raw_status',
      };
    }
    if (seenRaw.has(entry.raw_status)) {
      return {
        field: 'entries',
        message: `Trùng raw_status "${entry.raw_status}" trong cùng một phiên bản ánh xạ.`,
        entry: index,
        part: 'raw_status',
      };
    }
    seenRaw.add(entry.raw_status);
    if (!isTrackingCanonicalStatus(entry.canonical_status)) {
      return {
        field: 'entries',
        message: 'Trạng thái chuẩn phải thuộc 12 trạng thái vận hành hợp lệ (không dùng DRAFT).',
        entry: index,
        part: 'canonical_status',
      };
    }
  }
  return null;
}

export function decodeTrackingStatusResolution(raw: unknown): TrackingStatusResolution {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'carrier_code',
      'raw_status',
      'disposition',
      'canonical_status',
      'reason',
      'mapping_version',
      'effective_from',
      'resolved_at',
    ]) ||
    !isCarrierCode(raw.carrier_code) ||
    typeof raw.raw_status !== 'string' ||
    raw.raw_status.length === 0 ||
    !isIsoDateTime(raw.resolved_at)
  ) {
    throw new Error('invalid tracking status resolution');
  }

  if (raw.disposition === 'MAPPED') {
    if (
      !isTrackingCanonicalStatus(raw.canonical_status) ||
      raw.reason !== null ||
      typeof raw.mapping_version !== 'string' ||
      raw.mapping_version.length === 0 ||
      !isIsoDateTime(raw.effective_from)
    ) {
      throw new Error('invalid MAPPED resolution');
    }
    return {
      carrier_code: raw.carrier_code,
      raw_status: raw.raw_status,
      disposition: 'MAPPED',
      canonical_status: raw.canonical_status,
      reason: null,
      mapping_version: raw.mapping_version,
      effective_from: raw.effective_from,
      resolved_at: raw.resolved_at,
    };
  }

  if (raw.disposition === 'UNMAPPED') {
    if (raw.canonical_status !== null || !isUnmappedReason(raw.reason)) {
      throw new Error('invalid UNMAPPED resolution');
    }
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
    if (mappingVersion === undefined || effectiveFrom === undefined) {
      throw new Error('invalid UNMAPPED version metadata');
    }
    return {
      carrier_code: raw.carrier_code,
      raw_status: raw.raw_status,
      disposition: 'UNMAPPED',
      canonical_status: null,
      reason: raw.reason,
      mapping_version: mappingVersion,
      effective_from: effectiveFrom,
      resolved_at: raw.resolved_at,
    };
  }

  throw new Error('invalid disposition');
}

export function decodeMappingEntry(raw: unknown): TrackingStatusMappingEntry {
  if (
    !isObject(raw) ||
    !closed(raw, ['raw_status', 'canonical_status']) ||
    typeof raw.raw_status !== 'string' ||
    raw.raw_status.length === 0 ||
    !isTrackingCanonicalStatus(raw.canonical_status)
  ) {
    throw new Error('invalid mapping entry');
  }
  return {
    raw_status: raw.raw_status,
    canonical_status: raw.canonical_status,
  };
}

export function decodePublishedVersion(raw: unknown): TrackingStatusMappingVersionPublished {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'id',
      'carrier_code',
      'version',
      'effective_from',
      'source',
      'evidence_ref',
      'entries',
      'created_at',
    ]) ||
    !isUuidString(raw.id) ||
    !isCarrierCode(raw.carrier_code) ||
    typeof raw.version !== 'string' ||
    !isIsoDateTime(raw.effective_from) ||
    typeof raw.source !== 'string' ||
    typeof raw.evidence_ref !== 'string' ||
    !Array.isArray(raw.entries) ||
    !isIsoDateTime(raw.created_at)
  ) {
    throw new Error('invalid published mapping version');
  }
  return {
    id: raw.id,
    carrier_code: raw.carrier_code,
    version: raw.version,
    effective_from: raw.effective_from,
    source: raw.source,
    evidence_ref: raw.evidence_ref,
    entries: raw.entries.map(decodeMappingEntry),
    created_at: raw.created_at,
  };
}

export function decodeUnmappedStatus(raw: unknown): TrackingUnmappedStatus {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'carrier_code',
      'raw_status',
      'first_seen_at',
      'last_seen_at',
      'seen_count',
      'last_reason',
      'current',
    ]) ||
    !isCarrierCode(raw.carrier_code) ||
    typeof raw.raw_status !== 'string' ||
    raw.raw_status.length === 0 ||
    !isIsoDateTime(raw.first_seen_at) ||
    !isIsoDateTime(raw.last_seen_at) ||
    !isPosInt(raw.seen_count) ||
    !isUnmappedReason(raw.last_reason)
  ) {
    throw new Error('invalid unmapped status row');
  }
  return {
    carrier_code: raw.carrier_code,
    raw_status: raw.raw_status,
    first_seen_at: raw.first_seen_at,
    last_seen_at: raw.last_seen_at,
    seen_count: raw.seen_count,
    last_reason: raw.last_reason,
    current: decodeTrackingStatusResolution(raw.current),
  };
}

function classifyFailure(
  status: number,
  body: unknown
): Exclude<TrackingMappingApiResult<never>, { ok: true }> {
  const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
  const err = isObject(body) && isObject(body.error) ? body.error : null;
  const correlationId =
    meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
      ? meta.correlation_id
      : null;
  const code = err && typeof err.code === 'string' ? err.code : null;

  if (status === 401) return { ok: false, kind: 'unauthorized', correlationId };
  if (status === 403) return { ok: false, kind: 'forbidden', code, correlationId };
  if (status === 409) return { ok: false, kind: 'conflict', code, correlationId };
  if (status === 413) return { ok: false, kind: 'too_large', code, correlationId };
  if (status === 400) return { ok: false, kind: 'validation', code, correlationId };
  return { ok: false, kind: 'server', code, correlationId };
}

export async function listUnmappedTrackingStatuses(
  token: string,
  params: { carrierCode?: CarrierCode | ''; page?: number; pageSize?: number },
  signal?: AbortSignal
): Promise<TrackingMappingApiResult<UnmappedStatusPage>> {
  const qs = new URLSearchParams();
  if (params.carrierCode) qs.set('carrier_code', params.carrierCode);
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('page_size', String(params.pageSize));
  const query = qs.toString();
  const url = `${API_BASE}/api/v1/admin/tracking-status-mappings/unmapped-statuses${query ? `?${query}` : ''}`;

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
    if (!response.ok) return classifyFailure(response.status, body);

    if (
      !isObject(body) ||
      !closed(body, ['data', 'meta']) ||
      !Array.isArray(body.data) ||
      !isObject(body.meta) ||
      !closed(body.meta, ['correlation_id', 'carrier_code', 'page', 'page_size', 'total']) ||
      typeof body.meta.correlation_id !== 'string' ||
      (body.meta.carrier_code !== null && !isCarrierCode(body.meta.carrier_code)) ||
      !isPosInt(body.meta.page) ||
      !isPosInt(body.meta.page_size) ||
      !isNonNegInt(body.meta.total)
    ) {
      return { ok: false, kind: 'server', code: null, correlationId: null };
    }

    const cid = body.meta.correlation_id.length > 0 ? body.meta.correlation_id : null;
    try {
      return {
        ok: true,
        data: {
          items: body.data.map(decodeUnmappedStatus),
          carrierCode: body.meta.carrier_code,
          page: body.meta.page,
          pageSize: body.meta.page_size,
          total: body.meta.total,
        },
        correlationId: cid,
      };
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: cid };
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}

export async function publishTrackingStatusMappingVersion(
  token: string,
  input: TrackingStatusMappingVersionPublishRequest,
  signal?: AbortSignal
): Promise<TrackingMappingApiResult<TrackingStatusMappingVersionPublished>> {
  const url = `${API_BASE}/api/v1/admin/tracking-status-mappings/versions`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: null };
    }
    if (!response.ok) return classifyFailure(response.status, body);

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
      return { ok: true, data: decodePublishedVersion(body.data), correlationId: cid };
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: cid };
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}

export async function resolveTrackingStatus(
  token: string,
  params: { carrierCode: CarrierCode; rawStatus: string; at?: string },
  signal?: AbortSignal
): Promise<TrackingMappingApiResult<TrackingStatusResolution>> {
  const qs = new URLSearchParams();
  qs.set('carrier_code', params.carrierCode);
  qs.set('raw_status', params.rawStatus);
  if (params.at?.trim()) qs.set('at', params.at.trim());
  const url = `${API_BASE}/api/v1/tracking/status-mappings/resolve?${qs.toString()}`;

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
    if (!response.ok) return classifyFailure(response.status, body);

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
      return { ok: true, data: decodeTrackingStatusResolution(body.data), correlationId: cid };
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: cid };
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}
