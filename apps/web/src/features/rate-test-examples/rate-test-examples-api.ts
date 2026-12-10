import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RateCalculation } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { isRateCalculation } from '@/features/rate-simulation/simulation-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const STRICT_INT_RE = /^(?:0|[1-9]\d*)$/;

export const RATE_EXAMPLE_ZONES = [
  'INTRA_PROVINCE',
  'INTRA_REGION',
  'ADJACENT_REGION',
  'INTER_REGION',
  'SPECIAL',
] as const;

export type RateExampleZone = (typeof RATE_EXAMPLE_ZONES)[number];

export const RATE_EXAMPLE_ZONE_LABELS: Record<RateExampleZone, string> = {
  INTRA_PROVINCE: 'Nội tỉnh (INTRA_PROVINCE)',
  INTRA_REGION: 'Nội miền (INTRA_REGION)',
  ADJACENT_REGION: 'Cận miền (ADJACENT_REGION)',
  INTER_REGION: 'Liên miền (INTER_REGION)',
  SPECIAL: 'Tuyến đặc biệt (SPECIAL)',
};

export const INCOMPLETE_REASON_LABELS: Record<string, string> = {
  ZONE_NOT_PRICED: 'Vùng chưa có biểu giá',
  ABOVE_LAST_BRACKET: 'Vượt mức cân cuối và không có nấc vượt',
  AMOUNT_OUT_OF_RANGE: 'Tổng cước vượt giới hạn số nguyên an toàn',
};

export interface RateTestExampleDimensions {
  length: number;
  width: number;
  height: number;
}

export interface RateTestExampleItem {
  id: string;
  version_id: string;
  name: string;
  zone: RateExampleZone;
  actual_weight_g: number;
  dimensions_cm: RateTestExampleDimensions | null;
  expected_total_vnd: number | null;
  created_by: string;
  created_at: string;
}

export interface RateTestExampleRun {
  example: RateTestExampleItem;
  calculation: RateCalculation;
  passed: boolean;
}

export interface RateTestExampleSummary {
  total: number;
  passed: number;
  failed: number;
}

export interface RateTestExampleCollection {
  items: RateTestExampleRun[];
  summary: RateTestExampleSummary;
}

export interface CreateRateTestExamplePayload {
  name: string;
  zone: RateExampleZone;
  actual_weight_g: number;
  dimensions_cm: RateTestExampleDimensions | null;
  expected_total_vnd: number | null;
}

export interface RateTestExampleDraft {
  name: string;
  zone: RateExampleZone;
  actual_weight_g: string;
  length_cm: string;
  width_cm: string;
  height_cm: string;
  expectIncomplete: boolean;
  expected_total_vnd: string;
}

export type ExampleConflictCode =
  | 'INVALID_STATE_TRANSITION'
  | 'DUPLICATE_EXAMPLE_NAME'
  | 'EXAMPLE_LIMIT_REACHED'
  | 'CONFLICT';

export type ListRateExamplesResult =
  | { kind: 'ok'; data: RateTestExampleCollection; correlationId: string | null }
  | { kind: 'unauthorized'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not_found'; correlationId: string | null }
  | { kind: 'invalid_version'; correlationId: null }
  | { kind: 'unavailable'; correlationId: string | null };

export type CreateRateExampleResult =
  | { kind: 'ok'; item: RateTestExampleRun; correlationId: string | null }
  | { kind: 'unauthorized'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not_found'; correlationId: string | null }
  | { kind: 'conflict'; code: ExampleConflictCode; correlationId: string | null }
  | { kind: 'validation'; correlationId: string | null }
  | { kind: 'unavailable'; correlationId: string | null };

const EXAMPLE_KEYS = [
  'id',
  'version_id',
  'name',
  'zone',
  'actual_weight_g',
  'dimensions_cm',
  'expected_total_vnd',
  'created_by',
  'created_at',
] as const;

const RUN_KEYS = ['example', 'calculation', 'passed'] as const;
const SUMMARY_KEYS = ['total', 'passed', 'failed'] as const;
const DIM_KEYS = ['length', 'width', 'height'] as const;

function parseStrictInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!STRICT_INT_RE.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

export function validateRateTestExampleDraft(
  draft: RateTestExampleDraft
): { ok: true; payload: CreateRateTestExamplePayload } | { ok: false; errors: string[] } {
  const errors: string[] = [];

  const normalizedName = draft.name.normalize('NFC');
  const trimmedName = normalizedName.trim();
  if (!trimmedName || [...normalizedName].length > 120 || /\p{Cc}/u.test(normalizedName)) {
    errors.push('Tên ví dụ bắt buộc (1–120 ký tự, không chứa ký tự điều khiển).');
  }

  const weight = parseStrictInt(draft.actual_weight_g, 0, 1_000_000);
  if (weight === null) {
    errors.push('Cân nặng thực tế phải là số nguyên từ 0 đến 1.000.000 g.');
  }

  const sides = [draft.length_cm.trim(), draft.width_cm.trim(), draft.height_cm.trim()];
  const filledCount = sides.filter((s) => s !== '').length;
  let dimensions: RateTestExampleDimensions | null = null;
  if (filledCount > 0 && filledCount < 3) {
    errors.push('Kích thước hộp phải nhập đủ cả 3 chiều (Dài, Rộng, Cao) hoặc để trống cả 3.');
  } else if (filledCount === 3) {
    const length = parseStrictInt(sides[0], 1, 1_000);
    const width = parseStrictInt(sides[1], 1, 1_000);
    const height = parseStrictInt(sides[2], 1, 1_000);
    if (length === null || width === null || height === null) {
      errors.push('Mỗi chiều kích thước phải là số nguyên từ 1 đến 1.000 cm.');
    } else {
      dimensions = { length, width, height };
    }
  }

  let expectedTotal: number | null = null;
  if (!draft.expectIncomplete) {
    const total = parseStrictInt(draft.expected_total_vnd, 0, Number.MAX_SAFE_INTEGER);
    if (total === null) {
      errors.push(
        'Tổng cước kỳ vọng phải là số nguyên VND không âm (hoặc chọn kỳ vọng thiếu dữ liệu).'
      );
    } else {
      expectedTotal = total;
    }
  }

  if (errors.length > 0 || weight === null) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    payload: {
      name: normalizedName,
      zone: draft.zone,
      actual_weight_g: weight,
      dimensions_cm: dimensions,
      expected_total_vnd: expectedTotal,
    },
  };
}

function isSafeInt(v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}

function decodeDimensions(raw: unknown): RateTestExampleDimensions | null | undefined {
  if (raw === null) return null;
  if (!isObject(raw) || !closed(raw, [...DIM_KEYS])) return undefined;
  if (!isSafeInt(raw.length, 1, 1_000)) return undefined;
  if (!isSafeInt(raw.width, 1, 1_000)) return undefined;
  if (!isSafeInt(raw.height, 1, 1_000)) return undefined;
  return { length: raw.length, width: raw.width, height: raw.height };
}

function decodeExampleRun(raw: unknown, expectedVersionId: string): RateTestExampleRun | null {
  if (!isObject(raw) || !closed(raw, [...RUN_KEYS])) return null;
  if (typeof raw.passed !== 'boolean') return null;
  if (!isRateCalculation(raw.calculation)) return null;
  const ex = raw.example;
  if (!isObject(ex) || !closed(ex, [...EXAMPLE_KEYS])) return null;
  if (typeof ex.id !== 'string' || !isUuid(ex.id)) return null;
  if (
    typeof ex.version_id !== 'string' ||
    ex.version_id.toLowerCase() !== expectedVersionId.toLowerCase()
  ) {
    return null;
  }
  if (typeof ex.name !== 'string' || ex.name.trim().length === 0) return null;
  if (typeof ex.zone !== 'string' || !(RATE_EXAMPLE_ZONES as readonly string[]).includes(ex.zone)) {
    return null;
  }
  if (!isSafeInt(ex.actual_weight_g, 0, 1_000_000)) return null;
  const dims = decodeDimensions(ex.dimensions_cm);
  if (dims === undefined) return null;
  if (ex.expected_total_vnd !== null && !isSafeInt(ex.expected_total_vnd, 0)) return null;
  if (typeof ex.created_by !== 'string' || !isUuid(ex.created_by)) return null;
  if (typeof ex.created_at !== 'string') return null;

  return {
    example: {
      id: ex.id,
      version_id: ex.version_id,
      name: ex.name,
      zone: ex.zone as RateExampleZone,
      actual_weight_g: ex.actual_weight_g,
      dimensions_cm: dims,
      expected_total_vnd: ex.expected_total_vnd,
      created_by: ex.created_by,
      created_at: ex.created_at,
    },
    calculation: raw.calculation,
    passed: raw.passed,
  };
}

export function decodeExampleListEnvelope(
  body: unknown,
  expectedVersionId: string
): { data: RateTestExampleCollection; correlationId: string | null } | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isObject(meta) || !closed(meta, ['correlation_id'])) return null;
  if (typeof meta.correlation_id !== 'string' || !SAFE_ID.test(meta.correlation_id)) return null;
  if (!isObject(data) || !closed(data, ['items', 'summary'])) return null;
  if (!Array.isArray(data.items)) return null;
  if (!isObject(data.summary) || !closed(data.summary, [...SUMMARY_KEYS])) return null;
  if (
    !isSafeInt(data.summary.total, 0) ||
    !isSafeInt(data.summary.passed, 0) ||
    !isSafeInt(data.summary.failed, 0) ||
    data.summary.total !== data.items.length ||
    data.summary.passed + data.summary.failed !== data.summary.total
  ) {
    return null;
  }
  const items: RateTestExampleRun[] = [];
  for (const entry of data.items) {
    const decoded = decodeExampleRun(entry, expectedVersionId);
    if (!decoded) return null;
    items.push(decoded);
  }
  return {
    data: {
      items,
      summary: {
        total: data.summary.total,
        passed: data.summary.passed,
        failed: data.summary.failed,
      },
    },
    correlationId: meta.correlation_id,
  };
}

export function decodeExampleCreateEnvelope(
  body: unknown,
  expectedVersionId: string
): { item: RateTestExampleRun; correlationId: string | null } | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isObject(meta) || !closed(meta, ['correlation_id'])) return null;
  if (typeof meta.correlation_id !== 'string' || !SAFE_ID.test(meta.correlation_id)) return null;
  const item = decodeExampleRun(data, expectedVersionId);
  if (!item) return null;
  return { item, correlationId: meta.correlation_id };
}

function readCorrelation(response: Response, body: unknown): string | null {
  if (isObject(body) && isObject(body.meta)) {
    const corr = body.meta.correlation_id;
    if (typeof corr === 'string' && SAFE_ID.test(corr)) return corr;
  }
  const header = response.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

function readConflictCode(body: unknown): ExampleConflictCode {
  if (isObject(body) && isObject(body.error) && typeof body.error.code === 'string') {
    const code = body.error.code;
    if (
      code === 'INVALID_STATE_TRANSITION' ||
      code === 'DUPLICATE_EXAMPLE_NAME' ||
      code === 'EXAMPLE_LIMIT_REACHED'
    ) {
      return code;
    }
  }
  return 'CONFLICT';
}

export async function listRateTestExamples(
  token: string,
  versionId: string,
  signal?: AbortSignal
): Promise<ListRateExamplesResult> {
  const id = versionId.trim();
  if (!isUuid(id)) return { kind: 'invalid_version', correlationId: null };

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/rates/versions/${encodeURIComponent(id)}/examples`, {
      cache: 'no-store',
      signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: 'unavailable', correlationId: null };
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = readCorrelation(response, body);

  if (response.status === 401) return { kind: 'unauthorized', correlationId };
  if (response.status === 403) return { kind: 'forbidden', correlationId };
  if (response.status === 404) return { kind: 'not_found', correlationId };
  if (response.status === 200) {
    const decoded = decodeExampleListEnvelope(body, id);
    if (decoded) return { kind: 'ok', data: decoded.data, correlationId: decoded.correlationId };
  }
  return { kind: 'unavailable', correlationId };
}

export async function createRateTestExample(
  token: string,
  versionId: string,
  payload: CreateRateTestExamplePayload
): Promise<CreateRateExampleResult> {
  const id = versionId.trim();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/rates/versions/${encodeURIComponent(id)}/examples`, {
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
  if (response.status === 403) return { kind: 'forbidden', correlationId };
  if (response.status === 404) return { kind: 'not_found', correlationId };
  if (response.status === 409) {
    return { kind: 'conflict', code: readConflictCode(body), correlationId };
  }
  if (response.status === 400) return { kind: 'validation', correlationId };
  if (response.status === 201) {
    const decoded = decodeExampleCreateEnvelope(body, id);
    if (decoded) return { kind: 'ok', item: decoded.item, correlationId: decoded.correlationId };
  }
  return { kind: 'unavailable', correlationId };
}
