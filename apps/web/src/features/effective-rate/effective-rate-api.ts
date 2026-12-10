import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RateEffectiveVersion } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  clientRequestId,
  closed,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const EFFECTIVE_RATE_PATH = '/api/v1/rates/versions/effective';

const SERVICE_CODE_RE = /^[A-Z0-9][A-Z0-9_]{0,63}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const BASES = new Set<string>(['DATE', 'INSTANT_VN']);
const COVERAGES = new Set<string>(['COVERED', 'UNCOVERED']);

export type EffectiveRateQuery =
  | { carrierAccountId: string; serviceCode: string; basis: 'date'; value: string }
  | { carrierAccountId: string; serviceCode: string; basis: 'at'; value: string };

export type EffectiveRateFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class EffectiveRateError extends Error {
  readonly kind: EffectiveRateFailureKind;
  readonly correlationId: string | null;

  constructor(kind: EffectiveRateFailureKind, correlationId: string | null) {
    super(effectiveRateErrorMessage(kind));
    this.name = 'EffectiveRateError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function effectiveRateErrorMessage(kind: EffectiveRateFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền xem bảng giá hợp đồng.';
    case 'not-found':
      return 'Không tìm thấy tài khoản hãng vận chuyển trong phạm vi được cấp.';
    case 'validation':
      return 'Tham số tra cứu phiên bản bảng giá hiệu lực chưa hợp lệ.';
    case 'invalid':
      return 'Dữ liệu phiên bản bảng giá hiệu lực trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống tra cứu bảng giá hiệu lực tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

export function isRealCalendarDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1970 || year > 9999) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function isValidRfc3339Instant(value: string): boolean {
  const m = RFC3339_RE.exec(value);
  if (!m) return false;
  if (!isRealCalendarDate(`${m[1]}-${m[2]}-${m[3]}`)) return false;
  const parsed = Date.parse(value);
  return !Number.isNaN(parsed);
}

export function buildEffectiveRateQuery(form: {
  carrierAccountId: string;
  serviceCode: string;
  basis: 'date' | 'at';
  value: string;
}): { query: EffectiveRateQuery } | { error: string } {
  const carrierAccountId = form.carrierAccountId.trim();
  if (!isUuid(carrierAccountId)) {
    return { error: 'Mã tài khoản hãng vận chuyển không đúng định dạng.' };
  }
  const serviceCode = form.serviceCode.trim().toUpperCase();
  if (!SERVICE_CODE_RE.test(serviceCode)) {
    return { error: 'Mã dịch vụ chỉ gồm chữ in hoa, số và dấu gạch dưới (1–64 ký tự).' };
  }
  const value = form.value.trim();
  if (form.basis === 'date') {
    if (!isRealCalendarDate(value)) {
      return {
        error: 'Ngày nghiệp vụ phải là ngày lịch hợp lệ dạng YYYY-MM-DD (từ năm 1970 trở đi).',
      };
    }
    return { query: { carrierAccountId, serviceCode, basis: 'date', value } };
  }
  if (!isValidRfc3339Instant(value)) {
    return {
      error: 'Thời điểm phải đúng chuẩn RFC 3339 có múi giờ (ví dụ: 2026-12-05T17:00:00Z).',
    };
  }
  return { query: { carrierAccountId, serviceCode, basis: 'at', value } };
}

export function decodeRateEffectiveVersion(raw: unknown): RateEffectiveVersion {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, ['carrier_account_id', 'service_code', 'date', 'basis', 'coverage', 'version'])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.service_code !== 'string' ||
    !raw.service_code.trim() ||
    typeof raw.date !== 'string' ||
    !isRealCalendarDate(raw.date) ||
    typeof raw.basis !== 'string' ||
    !BASES.has(raw.basis) ||
    typeof raw.coverage !== 'string' ||
    !COVERAGES.has(raw.coverage)
  ) {
    throw new Error('invalid');
  }

  let version: RateEffectiveVersion['version'] = null;
  if (raw.coverage === 'UNCOVERED') {
    if (raw.version !== null) throw new Error('invalid');
  } else {
    if (!isObject(raw.version)) throw new Error('invalid');
    if (!closed(raw.version, ['id', 'version', 'effective_from', 'effective_to'])) {
      throw new Error('invalid');
    }
    if (
      !isUuidString(raw.version.id) ||
      !isVnd(raw.version.version, 1) ||
      typeof raw.version.effective_from !== 'string' ||
      !isRealCalendarDate(raw.version.effective_from) ||
      !(
        raw.version.effective_to === null ||
        (typeof raw.version.effective_to === 'string' &&
          isRealCalendarDate(raw.version.effective_to))
      )
    ) {
      throw new Error('invalid');
    }
    version = {
      id: raw.version.id,
      version: raw.version.version,
      effective_from: raw.version.effective_from,
      effective_to: raw.version.effective_to,
    };
  }

  return {
    carrier_account_id: raw.carrier_account_id,
    service_code: raw.service_code,
    date: raw.date,
    basis: raw.basis as RateEffectiveVersion['basis'],
    coverage: raw.coverage as RateEffectiveVersion['coverage'],
    version,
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

export async function fetchEffectiveRateVersion(
  query: EffectiveRateQuery,
  signal?: AbortSignal
): Promise<{ result: RateEffectiveVersion; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new EffectiveRateError('session', null);

  const params = new URLSearchParams({
    carrier_account_id: query.carrierAccountId,
    service_code: query.serviceCode,
  });
  params.set(query.basis, query.value);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${EFFECTIVE_RATE_PATH}?${params.toString()}`, {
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
    throw new EffectiveRateError('unavailable', requestId);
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
      throw new EffectiveRateError(code === 'SESSION_INVALID' ? 'stale-session' : 'session', cid);
    }
    if (res.status === 403) throw new EffectiveRateError('forbidden', cid);
    if (res.status === 404) throw new EffectiveRateError('not-found', cid);
    if (res.status === 400 || res.status === 413) throw new EffectiveRateError('validation', cid);
    throw new EffectiveRateError('unavailable', cid);
  }

  if (!isObject(body)) throw new EffectiveRateError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      result: decodeRateEffectiveVersion(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new EffectiveRateError('invalid', requestId);
  }
}
