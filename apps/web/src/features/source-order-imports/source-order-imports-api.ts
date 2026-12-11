import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { capabilityOffOf, type CapabilityOff } from '@/features/shop-entitlements/capability-off';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type SourceOrderImportField = components['schemas']['SourceOrderImportField'];
export type SourceOrderImportFieldMetric = components['schemas']['SourceOrderImportFieldMetric'];
export type SourceOrderImportIssue = components['schemas']['SourceOrderImportIssue'];
export type SourceOrderImportProfile = components['schemas']['SourceOrderImportProfile'];
export type SourceOrderImportRevision = components['schemas']['SourceOrderImportRevision'];

export type SourceOrderImportApiResult<T> =
  | { ok: true; status: number; data: T; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; correlationId: string | null }
  /** FEAT-ADM-06: 403 CAPABILITY_DISABLED, Ship Dễ switched BULK_IMPORT off for the shop. */
  | { ok: false; kind: 'capability_off'; capability: CapabilityOff; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'conflict' | 'too_large' | 'unsupported_media' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
      retryable: boolean;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SHA256_RE = /^[a-f0-9]{64}$/;

/** Template v1 columns the server refuses a file without (MISSING_COLUMN). */
export const REQUIRED_SOURCE_ORDER_COLUMNS = ['source_order_id', 'expected_cod_vnd'] as const;

export const TEMPLATE_FIELDS = new Set<string>([
  'source_order_id',
  'expected_cod_vnd',
  'carrier_code',
  'waybill',
  'delivery_status',
  'status_as_of',
  'created_on',
  'delivered_on',
  'declared_weight_g',
  'declared_value_vnd',
  'fee_payer',
]);
const ISSUE_CODES = new Set<string>([
  'REQUIRED',
  'INVALID',
  'DUPLICATE',
  'EXTRA_CELLS',
  'DATA_INCOMPLETE',
]);

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isSha256 = (v: unknown): v is string => typeof v === 'string' && SHA256_RE.test(v);
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function validateSourceOrderFileName(name: string): string | null {
  if (hasControlChar(name)) return 'Tên tệp không được chứa ký tự điều khiển.';
  const trimmed = name.trim();
  if (trimmed.length < 5 || !trimmed.toLowerCase().endsWith('.csv')) {
    return 'Tên tệp đơn hàng nguồn phải kết thúc bằng .csv và dài tối thiểu 5 ký tự.';
  }
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return 'Tên tệp không được chứa ký tự phân cách đường dẫn.';
  }
  return null;
}

export function validateSourceOrderCsv(csvText: string): string | null {
  if (!csvText.trim()) return 'Chọn tệp hoặc dán nội dung CSV để xem trước.';
  if (csvText.includes('\0')) return 'Tệp chứa ký tự không đọc được. Hãy xuất lại tệp CSV.';
  return null;
}

function decodeFieldMetric(raw: unknown): SourceOrderImportFieldMetric {
  if (
    !isObject(raw) ||
    !closed(raw, ['field', 'column_present', 'filled', 'missing', 'invalid']) ||
    typeof raw.field !== 'string' ||
    !TEMPLATE_FIELDS.has(raw.field) ||
    typeof raw.column_present !== 'boolean' ||
    !isNonNegInt(raw.filled) ||
    !isNonNegInt(raw.missing) ||
    !isNonNegInt(raw.invalid)
  ) {
    throw new Error('invalid field metric');
  }
  return {
    field: raw.field as SourceOrderImportField,
    column_present: raw.column_present,
    filled: raw.filled,
    missing: raw.missing,
    invalid: raw.invalid,
  };
}

function decodeIssue(raw: unknown): SourceOrderImportIssue {
  if (
    !isObject(raw) ||
    !closed(raw, ['row', 'field', 'code', 'severity']) ||
    !isPosInt(raw.row) ||
    typeof raw.field !== 'string' ||
    (raw.field !== 'row' && !TEMPLATE_FIELDS.has(raw.field)) ||
    typeof raw.code !== 'string' ||
    !ISSUE_CODES.has(raw.code) ||
    (raw.severity !== 'ERROR' && raw.severity !== 'WARNING')
  ) {
    throw new Error('invalid source order issue');
  }
  return {
    row: raw.row,
    field: raw.field as SourceOrderImportIssue['field'],
    code: raw.code as SourceOrderImportIssue['code'],
    severity: raw.severity,
  };
}

export function decodeSourceOrderProfile(raw: unknown): SourceOrderImportProfile {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'file_sha256',
      'file_bytes',
      'template_version',
      'blocked',
      'row_count',
      'valid_row_count',
      'warning_row_count',
      'error_row_count',
      'expected_cod_total_vnd',
      'fields',
      'issue_count',
      'issues',
      'issues_truncated',
    ]) ||
    !isSha256(raw.file_sha256) ||
    !isPosInt(raw.file_bytes) ||
    raw.template_version !== 1 ||
    typeof raw.blocked !== 'boolean' ||
    !isPosInt(raw.row_count) ||
    !isNonNegInt(raw.valid_row_count) ||
    !isNonNegInt(raw.warning_row_count) ||
    !isNonNegInt(raw.error_row_count) ||
    !isNonNegInt(raw.expected_cod_total_vnd) ||
    !Array.isArray(raw.fields) ||
    !isNonNegInt(raw.issue_count) ||
    !Array.isArray(raw.issues) ||
    typeof raw.issues_truncated !== 'boolean'
  ) {
    throw new Error('invalid source order profile');
  }
  if (raw.blocked !== raw.error_row_count > 0) {
    throw new Error('inconsistent blocked flag');
  }
  if (raw.valid_row_count + raw.warning_row_count + raw.error_row_count !== raw.row_count) {
    throw new Error('inconsistent row counts');
  }
  return {
    file_sha256: raw.file_sha256,
    file_bytes: raw.file_bytes,
    template_version: 1,
    blocked: raw.blocked,
    row_count: raw.row_count,
    valid_row_count: raw.valid_row_count,
    warning_row_count: raw.warning_row_count,
    error_row_count: raw.error_row_count,
    expected_cod_total_vnd: raw.expected_cod_total_vnd,
    fields: raw.fields.map(decodeFieldMetric),
    issue_count: raw.issue_count,
    issues: raw.issues.map(decodeIssue),
    issues_truncated: raw.issues_truncated,
  };
}

export function decodeSourceOrderRevision(raw: unknown): SourceOrderImportRevision {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'id',
      'revision',
      'status',
      'file_name',
      'file_size_bytes',
      'file_sha256',
      'mapping_version',
      'normalization_version',
      'row_count',
      'valid_row_count',
      'warning_row_count',
      'error_row_count',
      'expected_cod_total_vnd',
      'profile',
      'created_by',
      'created_at',
    ]) ||
    !isUuidString(raw.id) ||
    !isPosInt(raw.revision) ||
    (raw.status !== 'STAGED' && raw.status !== 'BLOCKED') ||
    typeof raw.file_name !== 'string' ||
    raw.file_name.trim().length === 0 ||
    !isPosInt(raw.file_size_bytes) ||
    !isSha256(raw.file_sha256) ||
    !isPosInt(raw.mapping_version) ||
    !isPosInt(raw.normalization_version) ||
    !isPosInt(raw.row_count) ||
    !isNonNegInt(raw.valid_row_count) ||
    !isNonNegInt(raw.warning_row_count) ||
    !isNonNegInt(raw.error_row_count) ||
    !isNonNegInt(raw.expected_cod_total_vnd) ||
    !isUuidString(raw.created_by) ||
    !isIsoDateTime(raw.created_at)
  ) {
    throw new Error('invalid source order revision');
  }
  const profile = decodeSourceOrderProfile(raw.profile);
  const expectedStatus = profile.blocked ? 'BLOCKED' : 'STAGED';
  if (raw.status !== expectedStatus) {
    throw new Error('revision status conflicts with profile blocked flag');
  }
  return {
    id: raw.id,
    revision: raw.revision,
    status: raw.status,
    file_name: raw.file_name,
    file_size_bytes: raw.file_size_bytes,
    file_sha256: raw.file_sha256,
    mapping_version: raw.mapping_version,
    normalization_version: raw.normalization_version,
    row_count: raw.row_count,
    valid_row_count: raw.valid_row_count,
    warning_row_count: raw.warning_row_count,
    error_row_count: raw.error_row_count,
    expected_cod_total_vnd: raw.expected_cod_total_vnd,
    profile,
    created_by: raw.created_by,
    created_at: raw.created_at,
  };
}

async function sendCsvRequest<T>(
  url: string,
  token: string,
  csvText: string,
  decodeData: (raw: unknown) => T,
  signal?: AbortSignal
): Promise<SourceOrderImportApiResult<T>> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'text/csv; charset=utf-8',
      },
      body: csvText,
      cache: 'no-store',
      signal,
    });

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: null, retryable: true };
    }

    if (response.ok) {
      if (!isObject(body) || !closed(body, ['data', 'meta']) || !isObject(body.meta)) {
        return { ok: false, kind: 'server', code: null, correlationId: null, retryable: false };
      }
      const cid =
        typeof body.meta.correlation_id === 'string' && body.meta.correlation_id.length > 0
          ? body.meta.correlation_id
          : null;
      try {
        return {
          ok: true,
          status: response.status,
          data: decodeData(body.data),
          correlationId: cid,
        };
      } catch {
        return { ok: false, kind: 'server', code: null, correlationId: cid, retryable: false };
      }
    }

    const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
    const err = isObject(body) && isObject(body.error) ? body.error : null;
    const correlationId =
      meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
        ? meta.correlation_id
        : null;
    // A file-level 400 names its reason in the `content` field entry (e.g. MISSING_COLUMN).
    const contentCode =
      err && Array.isArray(err.fields)
        ? err.fields.find((f) => isObject(f) && f.field === 'content' && typeof f.code === 'string')
            ?.code
        : undefined;
    const code =
      typeof contentCode === 'string'
        ? contentCode
        : err && typeof err.code === 'string'
          ? err.code
          : null;
    const retryable = Boolean(err && err.retryable === true);

    if (response.status === 401) return { ok: false, kind: 'unauthorized', correlationId };
    if (response.status === 403) {
      const capability = capabilityOffOf(body);
      return capability
        ? { ok: false, kind: 'capability_off', capability, correlationId }
        : { ok: false, kind: 'forbidden', correlationId };
    }
    if (response.status === 409) {
      return { ok: false, kind: 'conflict', code, correlationId, retryable };
    }
    if (response.status === 413) {
      return { ok: false, kind: 'too_large', code, correlationId, retryable: false };
    }
    if (response.status === 415) {
      return { ok: false, kind: 'unsupported_media', code, correlationId, retryable: false };
    }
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
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

export function profileSourceOrderImport(
  token: string,
  csvText: string,
  signal?: AbortSignal
): Promise<SourceOrderImportApiResult<SourceOrderImportProfile>> {
  return sendCsvRequest(
    `${API_BASE}/api/v1/imports/source-orders/profile`,
    token,
    csvText,
    decodeSourceOrderProfile,
    signal
  );
}

export function stageSourceOrderImport(
  token: string,
  fileName: string,
  csvText: string,
  signal?: AbortSignal
): Promise<SourceOrderImportApiResult<SourceOrderImportRevision>> {
  const qs = new URLSearchParams({ file_name: fileName.trim() }).toString();
  return sendCsvRequest(
    `${API_BASE}/api/v1/imports/source-orders?${qs}`,
    token,
    csvText,
    decodeSourceOrderRevision,
    signal
  );
}
