import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { capabilityOffOf, type CapabilityOff } from '@/features/shop-entitlements/capability-off';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const apiBase = () => `${API_BASE}/api/v1`;
const isRecord = isObject;
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));

function readMeta(raw: unknown): { correlation_id: string | null } | null {
  if (!isObject(raw)) return null;
  const cid = raw.correlation_id;
  if (cid !== undefined && cid !== null && typeof cid !== 'string') return null;
  return { correlation_id: typeof cid === 'string' && cid.length > 0 ? cid : null };
}

function readError(body: unknown): {
  code: string | null;
  correlationId: string | null;
  retryable: boolean;
} {
  if (!isObject(body)) return { code: null, correlationId: null, retryable: false };
  const err = isObject(body.error) ? body.error : null;
  const meta = isObject(body.meta) ? body.meta : null;
  const code = err && typeof err.code === 'string' ? err.code : null;
  const retryable = Boolean(err && err.retryable === true);
  const correlationId =
    meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
      ? meta.correlation_id
      : null;
  return { code, correlationId, retryable };
}

export type BankStatementImportSummary = components['schemas']['BankStatementImportSummary'];
export type BankStatementImport = components['schemas']['BankStatementImport'];
export type BankStatementIssue = components['schemas']['BankStatementIssue'];
export type BankStatementLine = components['schemas']['BankStatementLine'];
export type BankStatementLineIssue = components['schemas']['BankStatementLineIssue'];
export type BankStatementPromotion = components['schemas']['BankStatementPromotion'];

export type BankLineStatusFilter = '' | 'VALID' | 'WARNING' | 'ERROR';
export type BankLineDirectionFilter = '' | 'CREDIT' | 'DEBIT';

export type BankApiResult<T> =
  | { ok: true; status: number; data: T; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; correlationId: string | null }
  /** FEAT-ADM-06: 403 CAPABILITY_DISABLED, the platform switched the capability off (not a role 403). */
  | { ok: false; kind: 'capability_off'; capability: CapabilityOff; correlationId: string | null }
  | { ok: false; kind: 'not_found'; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'conflict' | 'too_large' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
      retryable: boolean;
    };

export interface BankImportListData {
  items: BankStatementImportSummary[];
  next_cursor: string | null;
}

export interface BankLineListData {
  import_id: string;
  items: BankStatementLine[];
  next_cursor: string | null;
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const ISSUE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_RE.test(value);
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function validateBankFileName(name: string): string | null {
  if (hasControlChar(name)) return 'Tên tệp không được chứa ký tự điều khiển.';
  const trimmed = name.trim();
  if (trimmed.length < 5 || !trimmed.toLowerCase().endsWith('.csv')) {
    return 'Tên tệp sao kê phải có đuôi .csv và dài tối thiểu 5 ký tự.';
  }
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return 'Tên tệp không được chứa ký tự phân cách đường dẫn.';
  }
  return null;
}

export function validateIssueCodeFilter(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!ISSUE_CODE_RE.test(trimmed)) {
    return 'Mã vấn đề phải bắt đầu bằng chữ in hoa, dài tối đa 64 ký tự và chỉ gồm chữ in hoa, số hoặc dấu gạch dưới.';
  }
  return null;
}

export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function decodeIssue(raw: unknown): BankStatementIssue {
  if (!isRecord(raw) || !closed(raw, ['row_number', 'field', 'code', 'severity'])) {
    throw new Error('invalid issue');
  }
  if (
    !isPosInt(raw.row_number) ||
    !nonEmpty(raw.field) ||
    !nonEmpty(raw.code) ||
    (raw.severity !== 'BLOCKING' && raw.severity !== 'WARNING')
  ) {
    throw new Error('invalid issue fields');
  }
  return {
    row_number: raw.row_number,
    field: raw.field,
    code: raw.code,
    severity: raw.severity,
  };
}

function decodeLineIssue(raw: unknown): BankStatementLineIssue {
  if (!isRecord(raw) || !closed(raw, ['field', 'code', 'severity'])) {
    throw new Error('invalid line issue');
  }
  if (
    !nonEmpty(raw.field) ||
    !nonEmpty(raw.code) ||
    (raw.severity !== 'BLOCKING' && raw.severity !== 'WARNING')
  ) {
    throw new Error('invalid line issue fields');
  }
  return {
    field: raw.field,
    code: raw.code,
    severity: raw.severity,
  };
}

const SUMMARY_KEYS = [
  'id',
  'revision',
  'status',
  'file_name',
  'file_size_bytes',
  'file_sha256',
  'mapping_version',
  'normalization_version',
  'line_count',
  'error_line_count',
  'warning_line_count',
  'duplicate_line_count',
  'candidate_line_count',
  'created_by',
  'created_at',
] as const;

export function decodeBankImportSummary(raw: unknown): BankStatementImportSummary {
  if (!isRecord(raw) || !closed(raw, [...SUMMARY_KEYS])) {
    throw new Error('invalid import summary');
  }
  if (
    !isUuidString(raw.id) ||
    !isPosInt(raw.revision) ||
    (raw.status !== 'STAGED' && raw.status !== 'BLOCKED') ||
    !nonEmpty(raw.file_name) ||
    !isPosInt(raw.file_size_bytes) ||
    !isSha256(raw.file_sha256) ||
    !isPosInt(raw.mapping_version) ||
    !isPosInt(raw.normalization_version) ||
    !isNonNegInt(raw.line_count) ||
    !isNonNegInt(raw.error_line_count) ||
    !isNonNegInt(raw.warning_line_count) ||
    !isNonNegInt(raw.duplicate_line_count) ||
    !isNonNegInt(raw.candidate_line_count) ||
    !isUuidString(raw.created_by) ||
    !isIsoDateTime(raw.created_at)
  ) {
    throw new Error('invalid import summary fields');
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
    line_count: raw.line_count,
    error_line_count: raw.error_line_count,
    warning_line_count: raw.warning_line_count,
    duplicate_line_count: raw.duplicate_line_count,
    candidate_line_count: raw.candidate_line_count,
    created_by: raw.created_by,
    created_at: raw.created_at,
  };
}

export function decodeBankImport(raw: unknown): BankStatementImport {
  if (!isRecord(raw) || !closed(raw, [...SUMMARY_KEYS, 'issues', 'issues_truncated'])) {
    throw new Error('invalid import');
  }
  if (!Array.isArray(raw.issues) || typeof raw.issues_truncated !== 'boolean') {
    throw new Error('invalid import issues');
  }
  const summaryRaw: Record<string, unknown> = {};
  for (const key of SUMMARY_KEYS) summaryRaw[key] = raw[key];
  const summary = decodeBankImportSummary(summaryRaw);
  return {
    ...summary,
    issues: raw.issues.map(decodeIssue),
    issues_truncated: raw.issues_truncated,
  };
}

export function decodeBankLine(raw: unknown): BankStatementLine {
  if (
    !isRecord(raw) ||
    !closed(raw, [
      'row_number',
      'status',
      'transaction_id',
      'posted_at',
      'amount_vnd',
      'direction',
      'transfer_reference',
      'counterparty_name_masked',
      'is_duplicate',
      'raw_sha256',
      'canonical_sha256',
      'raw_payload',
      'issues',
    ])
  ) {
    throw new Error('invalid bank line');
  }
  if (
    !isPosInt(raw.row_number) ||
    (raw.status !== 'VALID' && raw.status !== 'WARNING' && raw.status !== 'ERROR') ||
    (raw.transaction_id !== null && typeof raw.transaction_id !== 'string') ||
    (raw.posted_at !== null && !isIsoDateTime(raw.posted_at)) ||
    (raw.amount_vnd !== null && !isPosInt(raw.amount_vnd)) ||
    (raw.direction !== null && raw.direction !== 'CREDIT' && raw.direction !== 'DEBIT') ||
    (raw.transfer_reference !== null && typeof raw.transfer_reference !== 'string') ||
    (raw.counterparty_name_masked !== null && typeof raw.counterparty_name_masked !== 'string') ||
    typeof raw.is_duplicate !== 'boolean' ||
    !isSha256(raw.raw_sha256) ||
    (raw.canonical_sha256 !== null && !isSha256(raw.canonical_sha256)) ||
    !isRecord(raw.raw_payload) ||
    !Array.isArray(raw.issues)
  ) {
    throw new Error('invalid bank line fields');
  }
  // Enforce privacy invariant D6: masked counterparty only appears on CREDIT lines
  if (raw.direction === 'DEBIT' && raw.counterparty_name_masked !== null) {
    throw new Error('unexpected debit counterparty');
  }
  const rawPayload: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.raw_payload)) {
    if (typeof v !== 'string') throw new Error('invalid raw_payload value');
    rawPayload[k] = v;
  }
  return {
    row_number: raw.row_number,
    status: raw.status,
    transaction_id: raw.transaction_id,
    posted_at: raw.posted_at,
    amount_vnd: raw.amount_vnd,
    direction: raw.direction,
    transfer_reference: raw.transfer_reference,
    counterparty_name_masked: raw.counterparty_name_masked,
    is_duplicate: raw.is_duplicate,
    raw_sha256: raw.raw_sha256,
    canonical_sha256: raw.canonical_sha256,
    raw_payload: rawPayload,
    issues: raw.issues.map(decodeLineIssue),
  };
}

export function decodeBankPromotion(raw: unknown): BankStatementPromotion {
  if (
    !isRecord(raw) ||
    !closed(raw, [
      'import_id',
      'revision',
      'raw_source_file_id',
      'transaction_count',
      'credit_transaction_count',
      'debit_transaction_count',
      'duplicate_line_count',
      'promoted_by',
      'promoted_at',
    ])
  ) {
    throw new Error('invalid promotion');
  }
  if (
    !isUuidString(raw.import_id) ||
    !isPosInt(raw.revision) ||
    (raw.raw_source_file_id !== null && !isUuidString(raw.raw_source_file_id)) ||
    !isNonNegInt(raw.transaction_count) ||
    !isNonNegInt(raw.credit_transaction_count) ||
    !isNonNegInt(raw.debit_transaction_count) ||
    !isNonNegInt(raw.duplicate_line_count) ||
    !isUuidString(raw.promoted_by) ||
    !isIsoDateTime(raw.promoted_at)
  ) {
    throw new Error('invalid promotion fields');
  }
  return {
    import_id: raw.import_id,
    revision: raw.revision,
    raw_source_file_id: raw.raw_source_file_id,
    transaction_count: raw.transaction_count,
    credit_transaction_count: raw.credit_transaction_count,
    debit_transaction_count: raw.debit_transaction_count,
    duplicate_line_count: raw.duplicate_line_count,
    promoted_by: raw.promoted_by,
    promoted_at: raw.promoted_at,
  };
}

async function handleResponse<T>(
  response: Response,
  decodeData: (raw: unknown) => T
): Promise<BankApiResult<T>> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    return {
      ok: false,
      kind: 'server',
      code: null,
      correlationId: null,
      retryable: true,
    };
  }

  if (response.ok) {
    if (!isRecord(body) || !closed(body, ['data', 'meta'])) {
      return {
        ok: false,
        kind: 'server',
        code: null,
        correlationId: null,
        retryable: false,
      };
    }
    const meta = readMeta(body.meta);
    if (!meta) {
      return {
        ok: false,
        kind: 'server',
        code: null,
        correlationId: null,
        retryable: false,
      };
    }
    try {
      return {
        ok: true,
        status: response.status,
        data: decodeData(body.data),
        correlationId: meta.correlation_id,
      };
    } catch {
      return {
        ok: false,
        kind: 'server',
        code: null,
        correlationId: meta.correlation_id,
        retryable: false,
      };
    }
  }

  const err = readError(body);
  if (response.status === 401) {
    return { ok: false, kind: 'unauthorized', correlationId: err.correlationId };
  }
  if (response.status === 403) {
    const capability = capabilityOffOf(body);
    return capability
      ? { ok: false, kind: 'capability_off', capability, correlationId: err.correlationId }
      : { ok: false, kind: 'forbidden', correlationId: err.correlationId };
  }
  if (response.status === 404)
    return { ok: false, kind: 'not_found', correlationId: err.correlationId };
  if (response.status === 413) {
    return {
      ok: false,
      kind: 'too_large',
      code: err.code,
      correlationId: err.correlationId,
      retryable: false,
    };
  }
  if (response.status === 409) {
    return {
      ok: false,
      kind: 'conflict',
      code: err.code,
      correlationId: err.correlationId,
      retryable: err.retryable,
    };
  }
  if (response.status === 400) {
    return {
      ok: false,
      kind: 'validation',
      code: err.code,
      correlationId: err.correlationId,
      retryable: false,
    };
  }
  return {
    ok: false,
    kind: 'server',
    code: err.code,
    correlationId: err.correlationId,
    retryable: response.status >= 500 || err.retryable,
  };
}

export async function listBankStatementImports(
  token: string,
  options: { limit?: number; cursor?: string | null } = {},
  signal?: AbortSignal
): Promise<BankApiResult<BankImportListData>> {
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.cursor) params.set('cursor', options.cursor);
  const qs = params.toString();
  const url = `${apiBase()}/bank-statements/imports${qs ? `?${qs}` : ''}`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return await handleResponse(response, (raw) => {
      if (!isRecord(raw) || !closed(raw, ['items', 'next_cursor']) || !Array.isArray(raw.items)) {
        throw new Error('invalid import list');
      }
      if (raw.next_cursor !== null && !nonEmpty(raw.next_cursor)) {
        throw new Error('invalid next_cursor');
      }
      return {
        items: raw.items.map(decodeBankImportSummary),
        next_cursor: raw.next_cursor,
      };
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

export async function uploadBankStatementImport(
  token: string,
  input: { file_name: string; content_base64: string },
  signal?: AbortSignal
): Promise<BankApiResult<BankStatementImport>> {
  const url = `${apiBase()}/bank-statements/imports`;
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
    return await handleResponse(response, decodeBankImport);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

export async function getBankStatementImport(
  token: string,
  importId: string,
  signal?: AbortSignal
): Promise<BankApiResult<BankStatementImport>> {
  const url = `${apiBase()}/bank-statements/imports/${encodeURIComponent(importId)}`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return await handleResponse(response, decodeBankImport);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

export async function listBankStatementImportLines(
  token: string,
  importId: string,
  filters: {
    status?: BankLineStatusFilter;
    direction?: BankLineDirectionFilter;
    issue_code?: string;
    limit?: number;
    cursor?: string | null;
  } = {},
  signal?: AbortSignal
): Promise<BankApiResult<BankLineListData>> {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.direction) params.set('direction', filters.direction);
  if (filters.issue_code?.trim()) params.set('issue_code', filters.issue_code.trim());
  if (filters.limit !== undefined) params.set('limit', String(filters.limit));
  if (filters.cursor) params.set('cursor', filters.cursor);
  const qs = params.toString();
  const url = `${apiBase()}/bank-statements/imports/${encodeURIComponent(importId)}/lines${qs ? `?${qs}` : ''}`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return await handleResponse(response, (raw) => {
      if (
        !isRecord(raw) ||
        !closed(raw, ['import_id', 'items', 'next_cursor']) ||
        !isUuidString(raw.import_id) ||
        !Array.isArray(raw.items)
      ) {
        throw new Error('invalid line list');
      }
      if (raw.next_cursor !== null && !nonEmpty(raw.next_cursor)) {
        throw new Error('invalid line next_cursor');
      }
      return {
        import_id: raw.import_id,
        items: raw.items.map(decodeBankLine),
        next_cursor: raw.next_cursor,
      };
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}

/** Body-free POST per FEAT-IMP-05 D18: omits Content-Type and body. */
export async function promoteBankStatementImport(
  token: string,
  importId: string,
  signal?: AbortSignal
): Promise<BankApiResult<BankStatementPromotion>> {
  const url = `${apiBase()}/bank-statements/imports/${encodeURIComponent(importId)}/promotion`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return await handleResponse(response, decodeBankPromotion);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null, retryable: true };
  }
}
