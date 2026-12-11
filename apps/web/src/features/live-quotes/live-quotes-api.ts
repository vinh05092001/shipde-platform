import { sessionFetch as fetch } from '@/lib/session-transport';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  clientRequestId,
  closed,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';
import { decodeNormalizedQuoteOption, type NormalizedQuoteOption } from './normalized-quote';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const LIVE_QUOTES_PATH = '/api/v1/shipping-options/live-quotes';

const CARRIER_CODES = new Set<string>(['GHN', 'GHTK', 'VIETTEL_POST', 'JT']);
const AVAILABILITIES = new Set<string>([
  'AVAILABLE',
  'UNSUPPORTED',
  'UNKNOWN_ERROR',
  'ACCOUNT_ACTION_REQUIRED',
]);
const REASON_CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SERVICE_CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const GSO_CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;

const LEGACY_OPTION_KEYS = ['service_code', 'total_fee_vnd', 'expires_at', 'sla_days'];
const NORMALIZED_OPTION_KEYS = [...LEGACY_OPTION_KEYS, 'normalized'];

export interface LiveQuoteAddress {
  province_code: string;
  district_code: string;
  ward_code: string;
}

export interface LiveQuotePayload {
  origin: LiveQuoteAddress;
  destination: LiveQuoteAddress;
  parcel: {
    weight_gram: number;
    declared_value_vnd: number;
    length_cm?: number;
    width_cm?: number;
    height_cm?: number;
  };
  cod_amount_vnd: number;
  service_codes?: string[];
  account_ids?: string[];
}

export interface LiveQuoteOptionView {
  service_code: string;
  total_fee_vnd: number;
  expires_at: string | null;
  sla_days: { min_days: number; max_days: number } | null;
  normalized?: NormalizedQuoteOption;
}

export interface LiveQuoteResultView {
  carrier_account_id: string;
  carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
  availability: 'AVAILABLE' | 'UNSUPPORTED' | 'UNKNOWN_ERROR' | 'ACCOUNT_ACTION_REQUIRED';
  reason_code: string | null;
  latency_ms: number;
  options: LiveQuoteOptionView[];
}

export interface LiveQuoteDataView {
  results: LiveQuoteResultView[];
  truncated: boolean;
}

export type LiveQuoteFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'budget-exhausted'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class LiveQuoteError extends Error {
  readonly kind: LiveQuoteFailureKind;
  readonly correlationId: string | null;

  constructor(kind: LiveQuoteFailureKind, correlationId: string | null) {
    super(liveQuoteErrorMessage(kind));
    this.name = 'LiveQuoteError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function liveQuoteErrorMessage(kind: LiveQuoteFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền hỏi báo giá trực tiếp từ hãng vận chuyển.';
    case 'budget-exhausted':
      return 'Hết ngân sách thời gian 8 giây trước khi hỏi hãng. Vui lòng thử gửi lại yêu cầu.';
    case 'validation':
      return 'Thông tin tuyến, khối lượng, kích thước hoặc COD chưa hợp lệ.';
    case 'invalid':
      return 'Dữ liệu báo giá trực tiếp trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống báo giá trực tiếp tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function parseIntField(raw: string, min: number, max: number): number | null {
  const clean = raw.trim();
  if (!/^\d+$/.test(clean)) return null;
  const n = Number(clean);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

const DIM_FIELDS: LiveQuoteField[] = ['lengthCm', 'widthCm', 'heightCm'];

/** Form fields a rejected payload can name, in form order (the first one gets focus). */
export type LiveQuoteField =
  | 'originProvince'
  | 'originDistrict'
  | 'originWard'
  | 'destProvince'
  | 'destDistrict'
  | 'destWard'
  | 'weightGram'
  | 'declaredValueVnd'
  | 'codAmountVnd'
  | 'lengthCm'
  | 'widthCm'
  | 'heightCm'
  | 'serviceCodes';

export function buildLiveQuotePayload(form: {
  originProvince: string;
  originDistrict: string;
  originWard: string;
  destProvince: string;
  destDistrict: string;
  destWard: string;
  weightGram: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  declaredValueVnd: string;
  codAmountVnd: string;
  serviceCodes?: string;
  accountIds?: string[];
}): { payload: LiveQuotePayload } | { error: string; fields: LiveQuoteField[] } {
  const origin: LiveQuoteAddress = {
    province_code: form.originProvince.trim(),
    district_code: form.originDistrict.trim(),
    ward_code: form.originWard.trim(),
  };
  const destination: LiveQuoteAddress = {
    province_code: form.destProvince.trim(),
    district_code: form.destDistrict.trim(),
    ward_code: form.destWard.trim(),
  };
  const codes: [LiveQuoteField, string][] = [
    ['originProvince', origin.province_code],
    ['originDistrict', origin.district_code],
    ['originWard', origin.ward_code],
    ['destProvince', destination.province_code],
    ['destDistrict', destination.district_code],
    ['destWard', destination.ward_code],
  ];
  const badCodes = codes.filter(([, code]) => !GSO_CODE_RE.test(code)).map(([field]) => field);
  if (badCodes.length > 0) {
    return {
      error: 'Vui lòng nhập đầy đủ mã Tỉnh/Quận/Phường hợp lệ cho nơi gửi và nơi nhận.',
      fields: badCodes,
    };
  }

  const weight = parseIntField(form.weightGram, 1, 1_000_000);
  if (weight === null) {
    return {
      error: 'Khối lượng kiện hàng phải là số nguyên từ 1 đến 1.000.000 gram.',
      fields: ['weightGram'],
    };
  }
  const declared = parseIntField(form.declaredValueVnd, 0, 1_000_000_000_000);
  if (declared === null) {
    return {
      error: 'Giá trị khai báo phải là số nguyên VND không âm.',
      fields: ['declaredValueVnd'],
    };
  }
  const cod = parseIntField(form.codAmountVnd, 0, 1_000_000_000_000);
  if (cod === null) {
    return { error: 'Tiền thu hộ COD phải là số nguyên VND không âm.', fields: ['codAmountVnd'] };
  }

  const dims = [form.lengthCm.trim(), form.widthCm.trim(), form.heightCm.trim()];
  const filledDims = dims.filter((d) => d.length > 0);
  const parcel: LiveQuotePayload['parcel'] = {
    weight_gram: weight,
    declared_value_vnd: declared,
  };
  if (filledDims.length > 0) {
    if (filledDims.length !== 3) {
      return {
        error: 'Kích thước Dài / Rộng / Cao phải nhập đủ cả 3 chiều hoặc để trống cả 3.',
        fields: DIM_FIELDS.filter((_, i) => dims[i].length === 0),
      };
    }
    const l = parseIntField(dims[0], 1, 1000);
    const w = parseIntField(dims[1], 1, 1000);
    const h = parseIntField(dims[2], 1, 1000);
    if (l === null || w === null || h === null) {
      return {
        error: 'Mỗi chiều kích thước phải là số nguyên từ 1 đến 1.000 cm.',
        fields: DIM_FIELDS.filter((_, i) => [l, w, h][i] === null),
      };
    }
    parcel.length_cm = l;
    parcel.width_cm = w;
    parcel.height_cm = h;
  }

  const payload: LiveQuotePayload = {
    origin,
    destination,
    parcel,
    cod_amount_vnd: cod,
  };

  if (form.serviceCodes && form.serviceCodes.trim()) {
    const list = form.serviceCodes
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (list.length > 20 || list.some((s) => !SERVICE_CODE_RE.test(s))) {
      return {
        error: 'Mã dịch vụ chỉ gồm chữ, số, dấu gạch ngang/dưới (tối đa 20 mã).',
        fields: ['serviceCodes'],
      };
    }
    if (list.length > 0) payload.service_codes = list;
  }

  if (form.accountIds && form.accountIds.length > 0) {
    if (form.accountIds.some((id) => !isUuid(id))) {
      return { error: 'Danh sách mã tài khoản hãng phải gồm các UUID hợp lệ.', fields: [] };
    }
    payload.account_ids = form.accountIds;
  }

  return { payload };
}

function decodeOption(raw: unknown): LiveQuoteOptionView {
  if (!isObject(raw)) throw new Error('invalid');
  const hasNormalized = Object.hasOwn(raw, 'normalized');
  if (!closed(raw, hasNormalized ? NORMALIZED_OPTION_KEYS : LEGACY_OPTION_KEYS)) {
    throw new Error('invalid');
  }
  if (
    typeof raw.service_code !== 'string' ||
    !raw.service_code.trim() ||
    !isVnd(raw.total_fee_vnd, 0) ||
    !(raw.expires_at === null || typeof raw.expires_at === 'string')
  ) {
    throw new Error('invalid');
  }
  let sla: LiveQuoteOptionView['sla_days'] = null;
  if (raw.sla_days !== null) {
    if (!isObject(raw.sla_days) || !closed(raw.sla_days, ['min_days', 'max_days'])) {
      throw new Error('invalid');
    }
    if (
      !isVnd(raw.sla_days.min_days, 0) ||
      !isVnd(raw.sla_days.max_days, 0) ||
      raw.sla_days.min_days > raw.sla_days.max_days
    ) {
      throw new Error('invalid');
    }
    sla = { min_days: raw.sla_days.min_days, max_days: raw.sla_days.max_days };
  }

  const base: LiveQuoteOptionView = {
    service_code: raw.service_code,
    total_fee_vnd: raw.total_fee_vnd,
    expires_at: raw.expires_at,
    sla_days: sla,
  };

  if (!hasNormalized) {
    return base;
  }

  const normalized = decodeNormalizedQuoteOption(raw.normalized, base);
  if (!normalized) throw new Error('invalid');
  return { ...base, normalized };
}

function decodeResult(raw: unknown): LiveQuoteResultView {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'carrier_account_id',
      'carrier_code',
      'availability',
      'reason_code',
      'latency_ms',
      'options',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.carrier_code !== 'string' ||
    !CARRIER_CODES.has(raw.carrier_code) ||
    typeof raw.availability !== 'string' ||
    !AVAILABILITIES.has(raw.availability) ||
    !(
      raw.reason_code === null ||
      (typeof raw.reason_code === 'string' && REASON_CODE_RE.test(raw.reason_code))
    ) ||
    !isVnd(raw.latency_ms, 0) ||
    !Array.isArray(raw.options)
  ) {
    throw new Error('invalid');
  }
  if (raw.availability === 'AVAILABLE' && raw.reason_code !== null) throw new Error('invalid');
  if (raw.availability !== 'AVAILABLE' && raw.options.length > 0) throw new Error('invalid');

  return {
    carrier_account_id: raw.carrier_account_id,
    carrier_code: raw.carrier_code as LiveQuoteResultView['carrier_code'],
    availability: raw.availability as LiveQuoteResultView['availability'],
    reason_code: raw.reason_code,
    latency_ms: raw.latency_ms,
    options: raw.options.map(decodeOption),
  };
}

export function decodeLiveQuoteData(raw: unknown): LiveQuoteDataView {
  if (!isObject(raw)) throw new Error('invalid');
  if (!closed(raw, ['results', 'truncated'])) throw new Error('invalid');
  if (
    !Array.isArray(raw.results) ||
    raw.results.length > 25 ||
    typeof raw.truncated !== 'boolean'
  ) {
    throw new Error('invalid');
  }
  return {
    results: raw.results.map(decodeResult),
    truncated: raw.truncated,
  };
}

function readEnvelopeMeta(body: unknown): { correlationId: string | null; code: string | null } {
  if (!isObject(body)) return { correlationId: null, code: null };
  const correlationId =
    isObject(body.meta) && typeof body.meta.correlation_id === 'string'
      ? body.meta.correlation_id.trim() || null
      : null;
  const code = isObject(body.error) && typeof body.error.code === 'string' ? body.error.code : null;
  return { correlationId, code };
}

export async function requestLiveQuotes(
  payload: LiveQuotePayload,
  signal?: AbortSignal,
  expectedToken?: string
): Promise<{ data: LiveQuoteDataView; correlationId: string }> {
  signal?.throwIfAborted();
  const token = storedSessionToken();
  if (!token) throw new LiveQuoteError('session', null);
  if (expectedToken !== undefined && token !== expectedToken) {
    throw new LiveQuoteError('stale-session', null);
  }

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${LIVE_QUOTES_PATH}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Correlation-Id': requestId,
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    signal?.throwIfAborted();
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new LiveQuoteError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  signal?.throwIfAborted();

  const headerCorrelationId = res.headers.get('x-correlation-id')?.trim() || null;
  const { correlationId, code } = readEnvelopeMeta(body);
  const cid = correlationId || headerCorrelationId || requestId;

  if (res.status !== 200) {
    if (res.status === 401) {
      const stale = expectedToken !== undefined && storedSessionToken() !== expectedToken;
      throw new LiveQuoteError(
        stale || code === 'SESSION_INVALID' ? 'stale-session' : 'session',
        cid
      );
    }
    if (res.status === 403) throw new LiveQuoteError('forbidden', cid);
    if (res.status === 503 && code === 'QUOTE_BUDGET_EXHAUSTED') {
      throw new LiveQuoteError('budget-exhausted', cid);
    }
    if (res.status === 400 || res.status === 413) throw new LiveQuoteError('validation', cid);
    throw new LiveQuoteError('unavailable', cid);
  }

  if (!isObject(body)) throw new LiveQuoteError('invalid', cid);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    const data = decodeLiveQuoteData(body.data);
    const returnedIds = data.results.map((result) => result.carrier_account_id.toLowerCase());
    const requestedIds = payload.account_ids?.map((id) => id.toLowerCase());
    if (
      new Set(returnedIds).size !== returnedIds.length ||
      (requestedIds && returnedIds.some((id) => !requestedIds.includes(id)))
    ) {
      throw new Error('invalid');
    }
    return {
      data,
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new LiveQuoteError('invalid', cid);
  }
}
