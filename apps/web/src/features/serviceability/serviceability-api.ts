import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ServiceabilityInput, ServiceabilityOption } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const SERVICEABILITY_PATH = '/api/v1/shipping-options/serviceability';

export type GoodsCategory = ServiceabilityInput['goods_categories'][number];
export type ServiceabilityAvailability = ServiceabilityOption['availability'];
export type ServiceabilityReason = ServiceabilityOption['reasons'][number];
export type ServiceabilityReasonCode = ServiceabilityReason['code'];

export interface ServiceabilityResultData {
  rules_version: string;
  catalog_revision: string;
  options: ServiceabilityOption[];
}

export const GOODS_CATEGORIES: readonly GoodsCategory[] = [
  'GENERAL',
  'DOCUMENT',
  'FOOD',
  'COSMETICS',
  'FRAGILE',
  'LIQUID',
  'BATTERY',
  'FLAMMABLE',
] as const;

const CARRIER_SET = new Set<string>(['GHN', 'GHTK', 'VIETTEL_POST', 'JT']);
const AVAILABILITY_SET = new Set<string>([
  'AVAILABLE',
  'UNSUPPORTED',
  'UNKNOWN_ERROR',
  'ACCOUNT_ACTION_REQUIRED',
  'INPUT_REQUIRED',
]);
const REASON_SET = new Set<string>([
  'ACCOUNT_NOT_ACTIVE',
  'ACCOUNT_EXPIRED',
  'ACCOUNT_AUTH_FAILED',
  'ADDRESS_LEVEL_REQUIRED',
  'ROUTE_NOT_SERVED',
  'WEIGHT_LIMIT_EXCEEDED',
  'SIZE_LIMIT_EXCEEDED',
  'COD_LIMIT_EXCEEDED',
  'GOODS_PROHIBITED',
  'GOODS_NOT_ALLOWED_FOR_SERVICE',
  'CARRIER_REJECTED',
  'CARRIER_DEGRADED',
  'PARTNER_CONFIRMATION_REQUIRED',
  'CARRIER_TIMEOUT',
  'CARRIER_UNAVAILABLE',
  'CARRIER_CHECK_UNAVAILABLE',
]);

export type ServiceabilityFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'validation'
  | 'unavailable'
  | 'invalid';

/** A 400 field error mapped onto the form field it names. */
export interface ServiceabilityFieldError {
  field: DraftField;
  code: string;
}

export class ServiceabilityError extends Error {
  readonly kind: ServiceabilityFailureKind;
  readonly correlationId: string | null;
  readonly fields: ServiceabilityFieldError[];

  constructor(
    kind: ServiceabilityFailureKind,
    correlationId: string | null,
    fields: ServiceabilityFieldError[] = []
  ) {
    super(serviceabilityErrorMessage(kind));
    this.name = 'ServiceabilityError';
    this.kind = kind;
    this.correlationId = correlationId;
    this.fields = fields;
  }
}

export function serviceabilityErrorMessage(kind: ServiceabilityFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền kiểm tra khả năng phục vụ hãng vận chuyển (cần quyền báo giá vận đơn).';
    case 'validation':
      return 'Mã địa chính, khối lượng, kích thước hoặc COD không hợp lệ. Vui lòng kiểm tra lại đầu vào.';
    case 'unavailable':
      return 'Máy chủ tạm thời bận. Vui lòng thử lại sau.';
    case 'invalid':
      return 'Phản hồi kiểm tra khả năng phục vụ từ máy chủ không đúng định dạng.';
  }
}

export interface ServiceabilityFormDraft {
  originProvince: string;
  originDistrict: string;
  originWard: string;
  destProvince: string;
  destDistrict: string;
  destWard: string;
  weightG: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  codVnd: string;
  goods: GoodsCategory[];
}

function parsePositiveInt(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function parseNonNegativeInt(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function buildEndpoint(provinceRaw: string, districtRaw: string, wardRaw: string) {
  const province_code = provinceRaw.trim();
  if (!province_code) return null;
  const district_code = districtRaw.trim();
  const ward_code = wardRaw.trim();
  return {
    province_code,
    ...(district_code ? { district_code } : {}),
    ...(ward_code ? { ward_code } : {}),
  };
}

export type DraftField = keyof ServiceabilityFormDraft;

const SERVER_FIELD: Record<string, DraftField> = {
  'origin.province_code': 'originProvince',
  'origin.district_code': 'originDistrict',
  'origin.ward_code': 'originWard',
  'destination.province_code': 'destProvince',
  'destination.district_code': 'destDistrict',
  'destination.ward_code': 'destWard',
  'parcel.weight_g': 'weightG',
  'parcel.length_cm': 'lengthCm',
  'parcel.width_cm': 'widthCm',
  'parcel.height_cm': 'heightCm',
  cod_amount_vnd: 'codVnd',
  goods_categories: 'goods',
};

/** Known form fields from the canonical envelope's `error.fields`; the rest are dropped. */
export function serverFieldErrors(body: unknown): ServiceabilityFieldError[] {
  const raw = isObject(body) && isObject(body.error) ? body.error.fields : undefined;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!isObject(entry) || typeof entry.field !== 'string' || typeof entry.code !== 'string')
      return [];
    const field = SERVER_FIELD[entry.field];
    return field ? [{ field, code: entry.code }] : [];
  });
}

/**
 * Build a schema-valid ServiceabilityInput; returns the error message and the draft fields behind
 * it if partial dimensions or invalid ints.
 */
export function buildServiceabilityInput(
  draft: ServiceabilityFormDraft
): { ok: true; input: ServiceabilityInput } | { ok: false; error: string; fields: DraftField[] } {
  const origin = buildEndpoint(draft.originProvince, draft.originDistrict, draft.originWard);
  if (!origin) {
    return {
      ok: false,
      error: 'Vui lòng nhập mã tỉnh/thành phố gửi hàng.',
      fields: ['originProvince'],
    };
  }

  const destination = buildEndpoint(draft.destProvince, draft.destDistrict, draft.destWard);
  if (!destination) {
    return {
      ok: false,
      error: 'Vui lòng nhập mã tỉnh/thành phố nhận hàng.',
      fields: ['destProvince'],
    };
  }

  const weight_g = parsePositiveInt(draft.weightG);
  if (weight_g === null) {
    return {
      ok: false,
      error: 'Khối lượng (gram) phải là số nguyên dương.',
      fields: ['weightG'],
    };
  }

  const dims = [draft.lengthCm.trim(), draft.widthCm.trim(), draft.heightCm.trim()];
  const DIM_FIELDS: DraftField[] = ['lengthCm', 'widthCm', 'heightCm'];
  const filledDims = dims.filter((d) => d !== '').length;
  if (filledDims > 0 && filledDims < 3) {
    return {
      ok: false,
      error: 'Hãy nhập đủ cả 3 kích thước (dài, rộng, cao) hoặc để trống cả 3.',
      fields: DIM_FIELDS.filter((_, i) => dims[i] === ''),
    };
  }

  let parcel: ServiceabilityInput['parcel'];
  if (filledDims === 3) {
    const length_cm = parsePositiveInt(dims[0]);
    const width_cm = parsePositiveInt(dims[1]);
    const height_cm = parsePositiveInt(dims[2]);
    if (length_cm === null || width_cm === null || height_cm === null) {
      return {
        ok: false,
        error: 'Các kích thước (cm) phải là số nguyên dương.',
        fields: DIM_FIELDS.filter((_, i) => parsePositiveInt(dims[i]) === null),
      };
    }
    parcel = { weight_g, length_cm, width_cm, height_cm };
  } else {
    parcel = { weight_g };
  }

  const cod_amount_vnd = parseNonNegativeInt(draft.codVnd);
  if (cod_amount_vnd === null) {
    return {
      ok: false,
      error: 'Tiền thu hộ COD (VND) phải là số nguyên không âm.',
      fields: ['codVnd'],
    };
  }

  const goods_categories = Array.from(new Set(draft.goods));
  if (goods_categories.length === 0) {
    return { ok: false, error: 'Vui lòng chọn ít nhất một nhóm hàng hóa.', fields: ['goods'] };
  }

  return {
    ok: true,
    input: {
      origin,
      destination,
      parcel,
      cod_amount_vnd,
      goods_categories,
    },
  };
}

const OPTION_KEYS = [
  'carrier_account_id',
  'carrier_code',
  'environment',
  'service_code',
  'service_type',
  'availability',
  'reasons',
  'input_hash',
];
const RESULT_KEYS = ['rules_version', 'catalog_revision', 'options'];

const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

export function decodeServiceabilityReason(raw: unknown): ServiceabilityReason | null {
  if (!isObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.some((k) => k !== 'code' && k !== 'field')) return null;
  if (typeof raw.code !== 'string' || !REASON_SET.has(raw.code)) return null;
  if (raw.field !== undefined && !isNonEmpty(raw.field)) return null;
  return raw.field !== undefined
    ? { code: raw.code as ServiceabilityReasonCode, field: raw.field }
    : { code: raw.code as ServiceabilityReasonCode };
}

export function decodeServiceabilityOption(raw: unknown): ServiceabilityOption | null {
  if (!isObject(raw) || !closed(raw, OPTION_KEYS)) return null;
  if (!isUuid(raw.carrier_account_id)) return null;
  if (typeof raw.carrier_code !== 'string' || !CARRIER_SET.has(raw.carrier_code)) return null;
  if (
    !isNonEmpty(raw.environment) ||
    !isNonEmpty(raw.service_code) ||
    !isNonEmpty(raw.service_type)
  ) {
    return null;
  }
  if (typeof raw.availability !== 'string' || !AVAILABILITY_SET.has(raw.availability)) return null;
  if (!Array.isArray(raw.reasons)) return null;
  if (!isNonEmpty(raw.input_hash)) return null;

  const reasons: ServiceabilityReason[] = [];
  for (const item of raw.reasons) {
    const decoded = decodeServiceabilityReason(item);
    if (!decoded) return null;
    reasons.push(decoded);
  }

  if (raw.availability === 'AVAILABLE' && reasons.length > 0) return null;
  if (raw.availability !== 'AVAILABLE' && reasons.length === 0) return null;

  return {
    carrier_account_id: raw.carrier_account_id as string,
    carrier_code: raw.carrier_code as ServiceabilityOption['carrier_code'],
    environment: raw.environment,
    service_code: raw.service_code,
    service_type: raw.service_type,
    availability: raw.availability as ServiceabilityAvailability,
    reasons,
    input_hash: raw.input_hash,
  };
}

export function decodeServiceabilityResult(raw: unknown): ServiceabilityResultData | null {
  if (!isObject(raw) || !closed(raw, RESULT_KEYS)) return null;
  if (!isNonEmpty(raw.rules_version) || !isNonEmpty(raw.catalog_revision)) return null;
  if (!Array.isArray(raw.options)) return null;
  const options: ServiceabilityOption[] = [];
  for (const item of raw.options) {
    const decoded = decodeServiceabilityOption(item);
    if (!decoded) return null;
    options.push(decoded);
  }
  return {
    rules_version: raw.rules_version,
    catalog_revision: raw.catalog_revision,
    options,
  };
}

const readCorrelationId = (body: unknown): string | null =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function checkServiceability(
  token: string,
  input: ServiceabilityInput,
  signal: AbortSignal
): Promise<{ result: ServiceabilityResultData; correlationId: string | null }> {
  if (storedSessionToken() !== token) {
    throw new ServiceabilityError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${SERVICEABILITY_PATH}`, {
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
    throw new ServiceabilityError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new ServiceabilityError('session', correlationId);
  if (response.status === 403) throw new ServiceabilityError('forbidden', correlationId);
  if (response.status === 400 || response.status === 413) {
    throw new ServiceabilityError('validation', correlationId, serverFieldErrors(body));
  }
  if (response.status !== 200) throw new ServiceabilityError('unavailable', correlationId);

  const result = isObject(body) ? decodeServiceabilityResult(body.data) : null;
  if (!result) throw new ServiceabilityError('invalid', correlationId);

  return { result, correlationId };
}
