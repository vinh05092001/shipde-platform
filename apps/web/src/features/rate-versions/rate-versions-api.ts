import type { RateVersion } from '@shipde/contracts';
import {
  clientRequestId,
  isDate,
  isObject,
  isTimestamp,
  isUuid,
  kindForStatus,
  type FailureKind,
} from '@/features/claim-policies/claim-policies-api';
import {
  sessionRequest,
  type SessionAnswer,
  type SessionOwner,
} from '@/features/claim-policies/session-request';
import { correlationOf } from '@/features/settlement-policies/settlement-policies-api';

const BASE = '/api/v1/rates/versions';
const STATUSES = ['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED'];
const VAT_ROUNDING = ['HALF_UP', 'UP', 'DOWN'];
const SERVICE_CODE = /^[A-Z0-9][A-Z0-9_]{0,63}$/;

/** `missing` is the canonical 404: unknown, another shop's or an out-of-grant version (D10). */
export type VersionFailureKind = FailureKind | 'missing';

/** Fixed Vietnamese text per kind: server messages are never shown (D10). */
const MESSAGES: Record<VersionFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  replaced: 'Phiên này đã được thay bằng một lần đăng nhập khác.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền xem biểu giá và chính sách hợp đồng.',
  validation: 'Mã phiên bản không hợp lệ. Hãy kiểm tra lại mã.',
  unavailable: 'Chưa tải được phiên bản biểu giá. Dữ liệu không thay đổi.',
  missing: 'Không tìm thấy phiên bản biểu giá này trong cửa hàng và tài khoản hãng bạn được xem.',
};

export class RateVersionApiError extends Error {
  constructor(
    readonly kind: VersionFailureKind,
    readonly correlationId: string
  ) {
    super(MESSAGES[kind]);
    this.name = 'RateVersionApiError';
  }
}

/** The published `RateVersion` is closed (`additionalProperties: false`). */
const VERSION_KEYS = `id carrier_account_id service_code version status effective_from effective_to
  source_reference volumetric_divisor weight_rounding_step_g vat_rate_bps prices_include_vat
  vat_rounding zones created_by created_at submitted_by submitted_at reviewed_by reviewed_at
  review_note`.split(/\s+/);
const isInt = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const nullOr = (v: unknown, check: (x: unknown) => boolean) => v === null || check(v);

/**
 * The stored header and review trail, checked against the published schema. Zones are checked as
 * 1-5 objects only: their brackets are shown by the structured rules view (FEAT-RATE-02 B1).
 */
export function isRateVersion(v: unknown): v is RateVersion {
  if (!isObject(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== VERSION_KEYS.length || !VERSION_KEYS.every((k) => Object.hasOwn(v, k)))
    return false;
  return (
    isUuid(v.id) &&
    isUuid(v.carrier_account_id) &&
    typeof v.service_code === 'string' &&
    SERVICE_CODE.test(v.service_code) &&
    isInt(v.version, 1, Number.MAX_SAFE_INTEGER) &&
    STATUSES.includes(v.status as string) &&
    isDate(v.effective_from) &&
    nullOr(v.effective_to, isDate) &&
    typeof v.source_reference === 'string' &&
    nullOr(v.volumetric_divisor, (d) => isInt(d, 1000, 20000)) &&
    isInt(v.weight_rounding_step_g, 1, 10000) &&
    isInt(v.vat_rate_bps, 0, 10000) &&
    typeof v.prices_include_vat === 'boolean' &&
    VAT_ROUNDING.includes(v.vat_rounding as string) &&
    Array.isArray(v.zones) &&
    v.zones.length >= 1 &&
    v.zones.length <= 5 &&
    v.zones.every(isObject) &&
    isUuid(v.created_by) &&
    isTimestamp(v.created_at) &&
    nullOr(v.submitted_by, isUuid) &&
    nullOr(v.submitted_at, isTimestamp) &&
    nullOr(v.reviewed_by, isUuid) &&
    nullOr(v.reviewed_at, isTimestamp) &&
    nullOr(v.review_note, (n) => typeof n === 'string')
  );
}

/** Strict decode of RateVersionResponse; any other shape is a failure, never partial data. */
export function decodeVersionBody(body: unknown): RateVersion | null {
  if (!isObject(body) || !isObject(body.meta)) return null;
  const correlation = body.meta.correlation_id;
  if (typeof correlation !== 'string' || correlation === '') return null;
  return isRateVersion(body.data) ? body.data : null;
}

/** The id the form accepts: a UUID, trimmed of surrounding spaces. Null sends nothing (D10). */
export function versionIdOf(input: string): string | null {
  const id = input.trim();
  return isUuid(id) ? id.toLowerCase() : null;
}

export interface LoadedVersion {
  version: RateVersion;
  correlationId: string;
}

export async function fetchRateVersion(
  owner: SessionOwner | null,
  id: string,
  signal: AbortSignal
): Promise<LoadedVersion> {
  let answer: SessionAnswer;
  try {
    answer = await sessionRequest(owner, `${BASE}/${encodeURIComponent(id)}`, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RateVersionApiError('unavailable', clientRequestId());
  }
  const correlationId = correlationOf(answer);
  if (answer.outcome === 'replaced') throw new RateVersionApiError('replaced', correlationId);
  if (answer.outcome === 'expired') throw new RateVersionApiError('session', correlationId);
  const { status } = answer;
  if (status === 404) throw new RateVersionApiError('missing', correlationId);
  if (status === null || status < 200 || status > 299)
    throw new RateVersionApiError(kindForStatus(status ?? 0), correlationId);
  const version = decodeVersionBody(answer.body);
  if (!version) throw new RateVersionApiError('unavailable', correlationId);
  return { version, correlationId };
}

export type ReviewAction = 'submit' | 'approve' | 'reject';

/** POST /rates/versions/{id}/{action}; reject carries `{ reason }`, the others `{}`. */
export async function postVersionReview(
  owner: SessionOwner | null,
  id: string,
  action: ReviewAction,
  reason: string | null,
  signal: AbortSignal
): Promise<SessionAnswer | null> {
  const body = JSON.stringify(action === 'reject' ? { reason } : {});
  const path = `${BASE}/${encodeURIComponent(id)}/${action}`;
  try {
    return await sessionRequest(owner, path, { method: 'POST', body, signal });
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}
