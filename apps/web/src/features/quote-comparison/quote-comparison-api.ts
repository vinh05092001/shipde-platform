import { sessionFetch as fetch } from '@/lib/session-transport';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import {
  decodeNormalizedQuoteOption,
  type NormalizedQuoteOption,
} from '@/features/live-quotes/normalized-quote';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const QUOTE_COMPARISON_PATH = '/api/v1/shipping-options/comparison';

export type QuoteBadge = 'CHEAPEST' | 'FASTEST' | 'BALANCED';
export type QuoteCarrier = 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
export type LiveQuoteAvailability =
  | 'AVAILABLE'
  | 'UNSUPPORTED'
  | 'UNKNOWN_ERROR'
  | 'ACCOUNT_ACTION_REQUIRED';

export interface QuoteSlaDays {
  min_days: number;
  max_days: number;
}

export interface LiveQuoteOption {
  service_code: string;
  total_fee_vnd: number;
  expires_at: string | null;
  sla_days: QuoteSlaDays | null;
  normalized?: NormalizedQuoteOption;
}

export interface LiveQuoteResult {
  carrier_account_id: string;
  carrier_code: QuoteCarrier;
  availability: LiveQuoteAvailability;
  reason_code: string | null;
  latency_ms: number;
  options: LiveQuoteOption[];
}

export interface ComparedQuoteOption {
  carrier_account_id: string;
  carrier_code: QuoteCarrier;
  service_code: string;
  total_fee_vnd: number;
  sla_days: QuoteSlaDays | null;
  expires_at: string | null;
  balanced_score: number | null;
  badges: QuoteBadge[];
  historical_performance: null;
}

export interface QuoteComparisonData {
  results: LiveQuoteResult[];
  truncated: boolean;
  compared_at: string;
  options: ComparedQuoteOption[];
  history: {
    available: false;
    reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE';
  };
}

export interface QuoteComparisonRequest {
  origin: { province_code: string; district_code: string; ward_code: string };
  destination: { province_code: string; district_code: string; ward_code: string };
  parcel: {
    weight_gram: number;
    declared_value_vnd: number;
    length_cm?: number;
    width_cm?: number;
    height_cm?: number;
  };
  cod_amount_vnd: number;
}

export interface QuoteComparisonDraft {
  originProvince: string;
  originDistrict: string;
  originWard: string;
  destProvince: string;
  destDistrict: string;
  destWard: string;
  weightGram: string;
  declaredValueVnd: string;
  codVnd: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
}

export type QuoteComparisonFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'validation'
  | 'budget-exhausted'
  | 'unavailable'
  | 'invalid';

export class QuoteComparisonError extends Error {
  readonly kind: QuoteComparisonFailureKind;
  readonly correlationId: string | null;

  constructor(kind: QuoteComparisonFailureKind, correlationId: string | null) {
    super(quoteComparisonErrorMessage(kind));
    this.name = 'QuoteComparisonError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function quoteComparisonErrorMessage(kind: QuoteComparisonFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền lấy và so sánh báo giá vận chuyển.';
    case 'validation':
      return 'Thông số tuyến địa chính, khối lượng, giá trị khai báo hoặc COD không hợp lệ.';
    case 'budget-exhausted':
      return 'Hết ngân sách thời gian lấy báo giá trực tiếp. Vui lòng thử lại.';
    case 'unavailable':
      return 'Máy chủ tạm thời bận. Vui lòng thử lại sau.';
    case 'invalid':
      return 'Phản hồi so sánh báo giá từ máy chủ không đúng định dạng.';
  }
}

function parsePosInt(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function parseNonNegInt(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** A rejected draft names the fields to mark, in form order (first one gets focus). */
export type QuoteComparisonBuildResult =
  | { ok: true; input: QuoteComparisonRequest }
  | { ok: false; error: string; fields: (keyof QuoteComparisonDraft)[] };

const blankOf = (draft: QuoteComparisonDraft, keys: (keyof QuoteComparisonDraft)[]) =>
  keys.filter((key) => draft[key].trim() === '');

export function buildQuoteComparisonRequest(
  draft: QuoteComparisonDraft
): QuoteComparisonBuildResult {
  const op = draft.originProvince.trim();
  const od = draft.originDistrict.trim();
  const ow = draft.originWard.trim();
  if (!op || !od || !ow) {
    return {
      ok: false,
      error: 'Vui lòng nhập đủ mã tỉnh, quận/huyện và phường/xã điểm gửi.',
      fields: blankOf(draft, ['originProvince', 'originDistrict', 'originWard']),
    };
  }

  const dp = draft.destProvince.trim();
  const dd = draft.destDistrict.trim();
  const dw = draft.destWard.trim();
  if (!dp || !dd || !dw) {
    return {
      ok: false,
      error: 'Vui lòng nhập đủ mã tỉnh, quận/huyện và phường/xã điểm nhận.',
      fields: blankOf(draft, ['destProvince', 'destDistrict', 'destWard']),
    };
  }

  const weight_gram = parsePosInt(draft.weightGram);
  if (weight_gram === null) {
    return {
      ok: false,
      error: 'Khối lượng (gram) phải là số nguyên dương.',
      fields: ['weightGram'],
    };
  }

  const declared_value_vnd = parseNonNegInt(draft.declaredValueVnd);
  if (declared_value_vnd === null) {
    return {
      ok: false,
      error: 'Giá trị khai báo (VND) phải là số nguyên không âm.',
      fields: ['declaredValueVnd'],
    };
  }

  const cod_amount_vnd = parseNonNegInt(draft.codVnd);
  if (cod_amount_vnd === null) {
    return {
      ok: false,
      error: 'Tiền thu hộ COD (VND) phải là số nguyên không âm.',
      fields: ['codVnd'],
    };
  }

  const dims = [draft.lengthCm.trim(), draft.widthCm.trim(), draft.heightCm.trim()];
  const filled = dims.filter((d) => d !== '').length;
  if (filled > 0 && filled < 3) {
    return {
      ok: false,
      error: 'Nhập đủ cả 3 kích thước (dài, rộng, cao) hoặc để trống cả 3.',
      fields: blankOf(draft, ['lengthCm', 'widthCm', 'heightCm']),
    };
  }

  const parcel: QuoteComparisonRequest['parcel'] = { weight_gram, declared_value_vnd };
  if (filled === 3) {
    const length_cm = parsePosInt(dims[0]);
    const width_cm = parsePosInt(dims[1]);
    const height_cm = parsePosInt(dims[2]);
    if (length_cm === null || width_cm === null || height_cm === null) {
      const dimKeys = ['lengthCm', 'widthCm', 'heightCm'] as const;
      return {
        ok: false,
        error: 'Kích thước (cm) phải là số nguyên dương.',
        fields: dimKeys.filter((key) => parsePosInt(draft[key]) === null),
      };
    }
    parcel.length_cm = length_cm;
    parcel.width_cm = width_cm;
    parcel.height_cm = height_cm;
  }

  return {
    ok: true,
    input: {
      origin: { province_code: op, district_code: od, ward_code: ow },
      destination: { province_code: dp, district_code: dd, ward_code: dw },
      parcel,
      cod_amount_vnd,
    },
  };
}

const CARRIER_SET = new Set<string>(['GHN', 'GHTK', 'VIETTEL_POST', 'JT']);
const AVAIL_SET = new Set<string>([
  'AVAILABLE',
  'UNSUPPORTED',
  'UNKNOWN_ERROR',
  'ACCOUNT_ACTION_REQUIRED',
]);
const BADGE_SET = new Set<string>(['CHEAPEST', 'FASTEST', 'BALANCED']);

const SLA_KEYS = ['min_days', 'max_days'];
const LIVE_OPT_KEYS = ['service_code', 'total_fee_vnd', 'expires_at', 'sla_days'];
const LIVE_OPT_NORMALIZED_KEYS = [...LIVE_OPT_KEYS, 'normalized'];
const LIVE_RES_KEYS = [
  'carrier_account_id',
  'carrier_code',
  'availability',
  'reason_code',
  'latency_ms',
  'options',
];
const COMPARED_OPT_KEYS = [
  'carrier_account_id',
  'carrier_code',
  'service_code',
  'total_fee_vnd',
  'sla_days',
  'expires_at',
  'balanced_score',
  'badges',
  'historical_performance',
];
const HISTORY_KEYS = ['available', 'reason_code'];
const DATA_KEYS = ['results', 'truncated', 'compared_at', 'options', 'history'];

const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

function decodeSla(raw: unknown): QuoteSlaDays | null | undefined {
  if (raw === null) return null;
  if (!isObject(raw) || !closed(raw, SLA_KEYS)) return undefined;
  const min = raw.min_days;
  const max = raw.max_days;
  if (
    typeof min !== 'number' ||
    !Number.isSafeInteger(min) ||
    min < 0 ||
    min > 60 ||
    typeof max !== 'number' ||
    !Number.isSafeInteger(max) ||
    max < min ||
    max > 60
  ) {
    return undefined;
  }
  return { min_days: min, max_days: max };
}

function decodeLiveOption(raw: unknown): LiveQuoteOption | null {
  if (!isObject(raw)) return null;
  const hasNormalized = Object.hasOwn(raw, 'normalized');
  if (!closed(raw, hasNormalized ? LIVE_OPT_NORMALIZED_KEYS : LIVE_OPT_KEYS)) return null;
  if (!isNonEmpty(raw.service_code)) return null;
  if (
    typeof raw.total_fee_vnd !== 'number' ||
    !Number.isSafeInteger(raw.total_fee_vnd) ||
    raw.total_fee_vnd < 0
  ) {
    return null;
  }
  if (raw.expires_at !== null && !isNonEmpty(raw.expires_at)) return null;
  const sla = decodeSla(raw.sla_days);
  if (sla === undefined) return null;
  const base: LiveQuoteOption = {
    service_code: raw.service_code,
    total_fee_vnd: raw.total_fee_vnd,
    expires_at: raw.expires_at as string | null,
    sla_days: sla,
  };
  if (!hasNormalized) return base;
  const normalized = decodeNormalizedQuoteOption(raw.normalized, base);
  if (!normalized) return null;
  return { ...base, normalized };
}

function decodeLiveResult(raw: unknown): LiveQuoteResult | null {
  if (!isObject(raw) || !closed(raw, LIVE_RES_KEYS)) return null;
  if (!isUuid(raw.carrier_account_id)) return null;
  if (typeof raw.carrier_code !== 'string' || !CARRIER_SET.has(raw.carrier_code)) return null;
  if (typeof raw.availability !== 'string' || !AVAIL_SET.has(raw.availability)) return null;
  if (raw.reason_code !== null && !isNonEmpty(raw.reason_code)) return null;
  if (
    typeof raw.latency_ms !== 'number' ||
    !Number.isFinite(raw.latency_ms) ||
    raw.latency_ms < 0
  ) {
    return null;
  }
  if (!Array.isArray(raw.options)) return null;
  const options: LiveQuoteOption[] = [];
  for (const item of raw.options) {
    const decoded = decodeLiveOption(item);
    if (!decoded) return null;
    options.push(decoded);
  }
  return {
    carrier_account_id: raw.carrier_account_id as string,
    carrier_code: raw.carrier_code as QuoteCarrier,
    availability: raw.availability as LiveQuoteAvailability,
    reason_code: raw.reason_code as string | null,
    latency_ms: raw.latency_ms,
    options,
  };
}

export function decodeComparedOption(raw: unknown): ComparedQuoteOption | null {
  if (!isObject(raw) || !closed(raw, COMPARED_OPT_KEYS)) return null;
  if (!isUuid(raw.carrier_account_id)) return null;
  if (typeof raw.carrier_code !== 'string' || !CARRIER_SET.has(raw.carrier_code)) return null;
  if (!isNonEmpty(raw.service_code)) return null;
  if (
    typeof raw.total_fee_vnd !== 'number' ||
    !Number.isSafeInteger(raw.total_fee_vnd) ||
    raw.total_fee_vnd < 0
  ) {
    return null;
  }
  const sla = decodeSla(raw.sla_days);
  if (sla === undefined) return null;
  if (raw.expires_at !== null && !isNonEmpty(raw.expires_at)) return null;

  let score: number | null;
  if (raw.balanced_score === null) {
    score = null;
  } else if (
    typeof raw.balanced_score === 'number' &&
    Number.isSafeInteger(raw.balanced_score) &&
    raw.balanced_score >= 0 &&
    raw.balanced_score <= 100
  ) {
    score = raw.balanced_score;
  } else {
    return null;
  }

  // D3: option without SLA cannot carry balanced_score, FASTEST, or BALANCED
  if (!Array.isArray(raw.badges)) return null;
  const badges: QuoteBadge[] = [];
  for (const b of raw.badges) {
    if (typeof b !== 'string' || !BADGE_SET.has(b)) return null;
    badges.push(b as QuoteBadge);
  }
  if (
    sla === null &&
    (score !== null || badges.includes('FASTEST') || badges.includes('BALANCED'))
  ) {
    return null;
  }
  if (raw.historical_performance !== null) return null;

  return {
    carrier_account_id: raw.carrier_account_id as string,
    carrier_code: raw.carrier_code as QuoteCarrier,
    service_code: raw.service_code,
    total_fee_vnd: raw.total_fee_vnd,
    sla_days: sla,
    expires_at: raw.expires_at as string | null,
    balanced_score: score,
    badges,
    historical_performance: null,
  };
}

export function decodeQuoteComparison(raw: unknown): QuoteComparisonData | null {
  if (!isObject(raw) || !closed(raw, DATA_KEYS)) return null;
  if (!Array.isArray(raw.results) || typeof raw.truncated !== 'boolean') return null;
  if (!isNonEmpty(raw.compared_at) || !Array.isArray(raw.options)) return null;
  if (!isObject(raw.history) || !closed(raw.history, HISTORY_KEYS)) return null;
  if (
    raw.history.available !== false ||
    raw.history.reason_code !== 'PERFORMANCE_SOURCE_UNAVAILABLE'
  ) {
    return null;
  }

  const results: LiveQuoteResult[] = [];
  for (const item of raw.results) {
    const decoded = decodeLiveResult(item);
    if (!decoded) return null;
    results.push(decoded);
  }

  const options: ComparedQuoteOption[] = [];
  for (const item of raw.options) {
    const decoded = decodeComparedOption(item);
    if (!decoded) return null;
    options.push(decoded);
  }

  return {
    results,
    truncated: raw.truncated,
    compared_at: raw.compared_at,
    options,
    history: { available: false, reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE' },
  };
}

const readCorrelationId = (body: unknown): string | null =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const readErrorCode = (body: unknown): string | null =>
  isObject(body) && isObject(body.error) && typeof body.error.code === 'string'
    ? body.error.code
    : null;

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function compareLiveQuotes(
  token: string,
  input: QuoteComparisonRequest,
  signal: AbortSignal
): Promise<{ comparison: QuoteComparisonData; correlationId: string | null }> {
  if (storedSessionToken() !== token) {
    throw new QuoteComparisonError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${QUOTE_COMPARISON_PATH}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Correlation-Id': reqId,
      },
      body: JSON.stringify(input),
    });
  } catch {
    throw new QuoteComparisonError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new QuoteComparisonError('session', correlationId);
  if (response.status === 403) throw new QuoteComparisonError('forbidden', correlationId);
  if (response.status === 400 || response.status === 413) {
    throw new QuoteComparisonError('validation', correlationId);
  }
  if (response.status === 503) {
    if (readErrorCode(body) === 'QUOTE_BUDGET_EXHAUSTED') {
      throw new QuoteComparisonError('budget-exhausted', correlationId);
    }
    throw new QuoteComparisonError('unavailable', correlationId);
  }
  if (response.status !== 200) throw new QuoteComparisonError('unavailable', correlationId);

  const comparison = isObject(body) ? decodeQuoteComparison(body.data) : null;
  if (!comparison) throw new QuoteComparisonError('invalid', correlationId);

  return { comparison, correlationId };
}
