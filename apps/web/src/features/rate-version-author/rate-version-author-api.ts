import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const RATE_ZONES = [
  'INTRA_PROVINCE',
  'INTRA_REGION',
  'ADJACENT_REGION',
  'INTER_REGION',
  'SPECIAL',
] as const;

export type RateZoneCode = (typeof RATE_ZONES)[number];

export const VAT_ROUNDING_MODES = ['HALF_UP', 'UP', 'DOWN'] as const;
export type VatRoundingMode = (typeof VAT_ROUNDING_MODES)[number];

export const RATE_STATUSES = ['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED'] as const;
export type RateVersionStatus = (typeof RATE_STATUSES)[number];

export const ZONE_LABELS: Record<RateZoneCode, string> = {
  INTRA_PROVINCE: 'Nội tỉnh (INTRA_PROVINCE)',
  INTRA_REGION: 'Nội miền (INTRA_REGION)',
  ADJACENT_REGION: 'Cận miền (ADJACENT_REGION)',
  INTER_REGION: 'Liên miền (INTER_REGION)',
  SPECIAL: 'Tuyến đặc biệt (SPECIAL)',
};

export const VAT_ROUNDING_LABELS: Record<VatRoundingMode, string> = {
  HALF_UP: 'Làm tròn chuẩn (HALF_UP)',
  UP: 'Làm tròn lên (UP)',
  DOWN: 'Làm tròn xuống (DOWN)',
};

export const MAX_FEE_VND = 1_000_000_000;
export const MAX_WEIGHT_G = 1_000_000;
export const MAX_BRACKETS = 50;

export interface RateBracketPayload {
  up_to_g: number;
  fee_vnd: number;
}

export interface RateExtraStepPayload {
  step_g: number;
  fee_vnd: number;
}

export interface RateZonePayload {
  zone: RateZoneCode;
  brackets: RateBracketPayload[];
  extra_step: RateExtraStepPayload | null;
}

export interface CreateRateVersionPayload {
  carrier_account_id: string;
  service_code: string;
  effective_from: string;
  effective_to: string | null;
  source_reference: string;
  volumetric_divisor: number | null;
  weight_rounding_step_g: number;
  vat_rate_bps: number;
  prices_include_vat: boolean;
  vat_rounding: VatRoundingMode;
  zones: RateZonePayload[];
}

export interface StructuredRateVersion {
  id: string;
  carrier_account_id: string;
  service_code: string;
  version: number;
  status: RateVersionStatus;
  effective_from: string;
  effective_to: string | null;
  source_reference: string;
  volumetric_divisor: number | null;
  weight_rounding_step_g: number;
  vat_rate_bps: number;
  prices_include_vat: boolean;
  vat_rounding: VatRoundingMode;
  zones: RateZonePayload[];
  created_by: string;
  created_at: string;
  submitted_by: string | null;
  submitted_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
}

export interface BracketDraft {
  id: string;
  up_to_g: string;
  fee_vnd: string;
}

export interface ZoneDraft {
  id: string;
  zone: RateZoneCode;
  brackets: BracketDraft[];
  hasExtraStep: boolean;
  extraStepG: string;
  extraFeeVnd: string;
}

export interface RateVersionDraft {
  carrier_account_id: string;
  service_code: string;
  effective_from: string;
  effective_to: string;
  source_reference: string;
  volumetric_divisor: string;
  weight_rounding_step_g: string;
  vat_rate_bps: string;
  prices_include_vat: boolean;
  vat_rounding: VatRoundingMode;
  zones: ZoneDraft[];
}

export type RateVersionAuthorResult =
  | { kind: 'ok'; version: StructuredRateVersion; correlationId: string | null }
  | { kind: 'unauthorized'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not_found'; correlationId: string | null }
  | { kind: 'conflict'; correlationId: string | null }
  | { kind: 'validation'; fields: string[]; correlationId: string | null }
  | { kind: 'payload_too_large'; correlationId: string | null }
  | { kind: 'unavailable'; correlationId: string | null };

const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SERVICE_CODE_RE = /^[A-Z0-9][A-Z0-9_]{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STRICT_INT_RE = /^(?:0|[1-9]\d*)$/;

const VERSION_KEYS = [
  'id',
  'carrier_account_id',
  'service_code',
  'version',
  'status',
  'effective_from',
  'effective_to',
  'source_reference',
  'volumetric_divisor',
  'weight_rounding_step_g',
  'vat_rate_bps',
  'prices_include_vat',
  'vat_rounding',
  'zones',
  'created_by',
  'created_at',
  'submitted_by',
  'submitted_at',
  'reviewed_by',
  'reviewed_at',
  'review_note',
] as const;

const ZONE_KEYS = ['zone', 'brackets', 'extra_step'] as const;
const BRACKET_KEYS = ['up_to_g', 'fee_vnd'] as const;
const STEP_KEYS = ['step_g', 'fee_vnd'] as const;

export function parseStrictInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!STRICT_INT_RE.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < min || num > max) return null;
  return num;
}

export function isValidCalendarDate(raw: string): boolean {
  if (!DATE_RE.test(raw)) return false;
  const d = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === raw;
}

export function validateRateVersionDraft(
  draft: RateVersionDraft
):
  | { ok: true; payload: CreateRateVersionPayload }
  | { ok: false; errors: string[]; fields: string[] } {
  const errors: string[] = [];
  /** DOM ids of the inputs that failed, so the form can mark and focus them. */
  const fields: string[] = [];

  const carrierAccountId = draft.carrier_account_id.trim();
  if (!isUuid(carrierAccountId)) {
    errors.push('Mã tài khoản hãng vận chuyển phải là UUID hợp lệ.');
    fields.push('rate-carrier-account');
  }

  const serviceCode = draft.service_code.trim();
  if (!SERVICE_CODE_RE.test(serviceCode)) {
    errors.push('Mã dịch vụ chỉ gồm chữ in hoa, số và dấu gạch dưới (1–64 ký tự).');
    fields.push('rate-service-code');
  }

  const effectiveFrom = draft.effective_from.trim();
  if (!isValidCalendarDate(effectiveFrom)) {
    errors.push('Ngày bắt đầu hiệu lực phải có định dạng YYYY-MM-DD hợp lệ.');
    fields.push('rate-effective-from');
  }

  const effectiveToRaw = draft.effective_to.trim();
  let effectiveTo: string | null = null;
  if (effectiveToRaw !== '') {
    if (!isValidCalendarDate(effectiveToRaw)) {
      errors.push('Ngày kết thúc hiệu lực phải có định dạng YYYY-MM-DD hợp lệ.');
      fields.push('rate-effective-to');
    } else if (isValidCalendarDate(effectiveFrom) && effectiveToRaw < effectiveFrom) {
      errors.push('Ngày kết thúc hiệu lực không được nhỏ hơn ngày bắt đầu.');
      fields.push('rate-effective-to');
    } else {
      effectiveTo = effectiveToRaw;
    }
  }

  const sourceRef = draft.source_reference.trim();
  if (!sourceRef || [...sourceRef].length > 512 || /\p{Cc}/u.test(sourceRef)) {
    errors.push(
      'Nguồn hợp đồng / điều khoản bắt buộc (tối đa 512 ký tự, không chứa ký tự điều khiển).'
    );
    fields.push('rate-source-ref');
  }

  const weightStep = parseStrictInt(draft.weight_rounding_step_g, 1, 10_000);
  if (weightStep === null) {
    errors.push('Bước làm tròn khối lượng phải là số nguyên từ 1 đến 10.000 g.');
    fields.push('rate-weight-step');
  }

  const divisorRaw = draft.volumetric_divisor.trim();
  let volumetricDivisor: number | null = null;
  if (divisorRaw !== '') {
    const parsedDivisor = parseStrictInt(divisorRaw, 1_000, 20_000);
    if (parsedDivisor === null) {
      errors.push('Hệ số quy đổi thể tích phải bỏ trống hoặc là số nguyên từ 1.000 đến 20.000.');
      fields.push('rate-volumetric-divisor');
    } else {
      volumetricDivisor = parsedDivisor;
    }
  }

  const vatRateBps = parseStrictInt(draft.vat_rate_bps, 0, 10_000);
  if (vatRateBps === null) {
    errors.push('Thuế suất VAT (bps) phải là số nguyên từ 0 đến 10.000 (ví dụ 800 = 8%).');
    fields.push('rate-vat-bps');
  }

  if (draft.zones.length === 0 || draft.zones.length > RATE_ZONES.length) {
    errors.push('Cần khai báo từ 1 đến 5 vùng cước.');
  }

  const seenZones = new Set<RateZoneCode>();
  const zones: RateZonePayload[] = [];
  for (let i = 0; i < draft.zones.length; i++) {
    const z = draft.zones[i];
    if (seenZones.has(z.zone)) {
      errors.push(`Vùng ${ZONE_LABELS[z.zone]} bị trùng lặp.`);
      fields.push(`zone-select-${z.id}`);
    }
    seenZones.add(z.zone);

    if (z.brackets.length === 0 || z.brackets.length > MAX_BRACKETS) {
      errors.push(`Vùng ${ZONE_LABELS[z.zone]} cần từ 1 đến 50 nấc khối lượng.`);
      continue;
    }

    let prevWeight = 0;
    const brackets: RateBracketPayload[] = [];
    for (let j = 0; j < z.brackets.length; j++) {
      const b = z.brackets[j];
      const upToG = parseStrictInt(b.up_to_g, 1, MAX_WEIGHT_G);
      const feeVnd = parseStrictInt(b.fee_vnd, 0, MAX_FEE_VND);
      if (upToG === null) {
        errors.push(
          `Vùng ${ZONE_LABELS[z.zone]}, nấc ${j + 1}: khối lượng tối đa phải là số nguyên 1–1.000.000 g.`
        );
        fields.push(`bracket-weight-${b.id}`);
      } else if (upToG <= prevWeight) {
        errors.push(
          `Vùng ${ZONE_LABELS[z.zone]}, nấc ${j + 1}: khối lượng tối đa phải tăng dần nghiêm ngặt.`
        );
        fields.push(`bracket-weight-${b.id}`);
      } else {
        prevWeight = upToG;
      }
      if (feeVnd === null) {
        errors.push(
          `Vùng ${ZONE_LABELS[z.zone]}, nấc ${j + 1}: tiền cước phải là số nguyên VND (0–1.000.000.000).`
        );
        fields.push(`bracket-fee-${b.id}`);
      }
      if (upToG !== null && feeVnd !== null) {
        brackets.push({ up_to_g: upToG, fee_vnd: feeVnd });
      }
    }

    let extraStep: RateExtraStepPayload | null = null;
    if (z.hasExtraStep) {
      const stepG = parseStrictInt(z.extraStepG, 1, MAX_WEIGHT_G);
      const feeVnd = parseStrictInt(z.extraFeeVnd, 0, MAX_FEE_VND);
      if (stepG === null || feeVnd === null) {
        errors.push(
          `Vùng ${ZONE_LABELS[z.zone]}: nấc vượt cân phải có cả bước khối lượng (g) và phụ phí nguyên VND.`
        );
        fields.push(stepG === null ? `extra-step-g-${z.id}` : `extra-fee-vnd-${z.id}`);
      } else {
        extraStep = { step_g: stepG, fee_vnd: feeVnd };
      }
    }

    zones.push({ zone: z.zone, brackets, extra_step: extraStep });
  }

  if (errors.length > 0 || weightStep === null || vatRateBps === null) {
    return { ok: false, errors, fields };
  }

  return {
    ok: true,
    payload: {
      carrier_account_id: carrierAccountId.toLowerCase(),
      service_code: serviceCode,
      effective_from: effectiveFrom,
      effective_to: effectiveTo,
      source_reference: sourceRef,
      volumetric_divisor: volumetricDivisor,
      weight_rounding_step_g: weightStep,
      vat_rate_bps: vatRateBps,
      prices_include_vat: draft.prices_include_vat,
      vat_rounding: draft.vat_rounding,
      zones,
    },
  };
}

function isSafeIntInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}

function decodeBracket(raw: unknown): RateBracketPayload | null {
  if (!isObject(raw) || !closed(raw, [...BRACKET_KEYS])) return null;
  if (!isSafeIntInRange(raw.up_to_g, 1, MAX_WEIGHT_G)) return null;
  if (!isSafeIntInRange(raw.fee_vnd, 0, MAX_FEE_VND)) return null;
  return { up_to_g: raw.up_to_g, fee_vnd: raw.fee_vnd };
}

function decodeExtraStep(raw: unknown): RateExtraStepPayload | null | undefined {
  if (raw === null) return null;
  if (!isObject(raw) || !closed(raw, [...STEP_KEYS])) return undefined;
  if (!isSafeIntInRange(raw.step_g, 1, MAX_WEIGHT_G)) return undefined;
  if (!isSafeIntInRange(raw.fee_vnd, 0, MAX_FEE_VND)) return undefined;
  return { step_g: raw.step_g, fee_vnd: raw.fee_vnd };
}

function decodeZone(raw: unknown): RateZonePayload | null {
  if (!isObject(raw) || !closed(raw, [...ZONE_KEYS])) return null;
  if (typeof raw.zone !== 'string' || !(RATE_ZONES as readonly string[]).includes(raw.zone)) {
    return null;
  }
  if (
    !Array.isArray(raw.brackets) ||
    raw.brackets.length === 0 ||
    raw.brackets.length > MAX_BRACKETS
  ) {
    return null;
  }
  const brackets: RateBracketPayload[] = [];
  let prev = 0;
  for (const item of raw.brackets) {
    const b = decodeBracket(item);
    if (!b || b.up_to_g <= prev) return null;
    prev = b.up_to_g;
    brackets.push(b);
  }
  const extraStep = decodeExtraStep(raw.extra_step);
  if (extraStep === undefined) return null;
  return {
    zone: raw.zone as RateZoneCode,
    brackets,
    extra_step: extraStep,
  };
}

export function decodeRateVersionEnvelope(
  body: unknown
): { version: StructuredRateVersion; correlationId: string | null } | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isObject(meta) || !closed(meta, ['correlation_id'])) return null;
  if (typeof meta.correlation_id !== 'string' || !SAFE_ID.test(meta.correlation_id)) return null;
  if (!isObject(data) || !closed(data, [...VERSION_KEYS])) return null;

  if (
    typeof data.id !== 'string' ||
    !isUuid(data.id) ||
    typeof data.carrier_account_id !== 'string' ||
    !isUuid(data.carrier_account_id) ||
    typeof data.created_by !== 'string' ||
    !isUuid(data.created_by)
  ) {
    return null;
  }
  if (typeof data.service_code !== 'string' || !SERVICE_CODE_RE.test(data.service_code))
    return null;
  if (!isSafeIntInRange(data.version, 1, Number.MAX_SAFE_INTEGER)) return null;
  if (
    typeof data.status !== 'string' ||
    !(RATE_STATUSES as readonly string[]).includes(data.status)
  ) {
    return null;
  }
  if (typeof data.effective_from !== 'string' || !isValidCalendarDate(data.effective_from))
    return null;
  if (
    data.effective_to !== null &&
    (typeof data.effective_to !== 'string' || !isValidCalendarDate(data.effective_to))
  ) {
    return null;
  }
  if (typeof data.source_reference !== 'string') return null;
  if (
    data.volumetric_divisor !== null &&
    !isSafeIntInRange(data.volumetric_divisor, 1_000, 20_000)
  ) {
    return null;
  }
  if (!isSafeIntInRange(data.weight_rounding_step_g, 1, 10_000)) return null;
  if (!isSafeIntInRange(data.vat_rate_bps, 0, 10_000)) return null;
  if (typeof data.prices_include_vat !== 'boolean') return null;
  if (
    typeof data.vat_rounding !== 'string' ||
    !(VAT_ROUNDING_MODES as readonly string[]).includes(data.vat_rounding)
  ) {
    return null;
  }
  if (typeof data.created_at !== 'string') return null;
  if (
    data.submitted_by !== null &&
    (typeof data.submitted_by !== 'string' || !isUuid(data.submitted_by))
  ) {
    return null;
  }
  if (data.submitted_at !== null && typeof data.submitted_at !== 'string') return null;
  if (
    data.reviewed_by !== null &&
    (typeof data.reviewed_by !== 'string' || !isUuid(data.reviewed_by))
  ) {
    return null;
  }
  if (data.reviewed_at !== null && typeof data.reviewed_at !== 'string') return null;
  if (data.review_note !== null && typeof data.review_note !== 'string') return null;

  if (
    !Array.isArray(data.zones) ||
    data.zones.length === 0 ||
    data.zones.length > RATE_ZONES.length
  ) {
    return null;
  }
  const zones: RateZonePayload[] = [];
  for (const item of data.zones) {
    const z = decodeZone(item);
    if (!z) return null;
    zones.push(z);
  }

  return {
    version: {
      id: data.id,
      carrier_account_id: data.carrier_account_id,
      service_code: data.service_code,
      version: data.version,
      status: data.status as RateVersionStatus,
      effective_from: data.effective_from,
      effective_to: data.effective_to,
      source_reference: data.source_reference,
      volumetric_divisor: data.volumetric_divisor,
      weight_rounding_step_g: data.weight_rounding_step_g,
      vat_rate_bps: data.vat_rate_bps,
      prices_include_vat: data.prices_include_vat,
      vat_rounding: data.vat_rounding as VatRoundingMode,
      zones,
      created_by: data.created_by,
      created_at: data.created_at,
      submitted_by: data.submitted_by,
      submitted_at: data.submitted_at,
      reviewed_by: data.reviewed_by,
      reviewed_at: data.reviewed_at,
      review_note: data.review_note,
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

function readValidationFields(body: unknown): string[] {
  if (!isObject(body) || !isObject(body.error) || !Array.isArray(body.error.details)) return [];
  const fields: string[] = [];
  for (const item of body.error.details) {
    if (
      isObject(item) &&
      typeof item.field === 'string' &&
      /^[A-Za-z0-9_.\[\]]{1,64}$/.test(item.field)
    ) {
      fields.push(item.field);
    }
  }
  return fields;
}

async function handleResponse(
  response: Response,
  okStatus: number
): Promise<RateVersionAuthorResult> {
  const body: unknown = await response.json().catch(() => null);
  const correlationId = readCorrelation(response, body);

  if (response.status === 401) return { kind: 'unauthorized', correlationId };
  if (response.status === 403) return { kind: 'forbidden', correlationId };
  if (response.status === 404) return { kind: 'not_found', correlationId };
  if (response.status === 409) return { kind: 'conflict', correlationId };
  if (response.status === 413) return { kind: 'payload_too_large', correlationId };
  if (response.status === 400) {
    return { kind: 'validation', fields: readValidationFields(body), correlationId };
  }
  if (response.status === okStatus) {
    const decoded = decodeRateVersionEnvelope(body);
    if (decoded) {
      return { kind: 'ok', version: decoded.version, correlationId: decoded.correlationId };
    }
  }
  return { kind: 'unavailable', correlationId };
}

export async function createRateVersion(
  token: string,
  payload: CreateRateVersionPayload
): Promise<RateVersionAuthorResult> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/rates/versions`, {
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
  return handleResponse(response, 201);
}

export async function fetchStructuredRateVersion(
  token: string,
  versionId: string
): Promise<RateVersionAuthorResult> {
  const id = versionId.trim();
  if (!isUuid(id)) {
    return { kind: 'validation', fields: ['id'], correlationId: null };
  }
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/rates/versions/${encodeURIComponent(id)}`, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
  } catch {
    return { kind: 'unavailable', correlationId: null };
  }
  return handleResponse(response, 200);
}
