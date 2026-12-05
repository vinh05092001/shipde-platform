import type {
  CarrierStatementDeductionEntry,
  CarrierStatementDeductionFinding,
  CarrierStatementDuplicateDeductions,
} from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  clientRequestId,
  closed,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const duplicateDeductionsPath = (importId: string) =>
  `/api/v1/carrier-statements/imports/${encodeURIComponent(importId)}/duplicate-deductions`;

const IMPORT_STATUSES = new Set<string>(['STAGED', 'BLOCKED']);
const FEE_COMPONENTS = new Set<string>(['BASE', 'SURCHARGE', 'COD', 'INSURANCE', 'RETURN', 'VAT']);
const FINDING_KINDS = new Set<string>(['IDENTICAL_LINE', 'SAME_AMOUNT', 'DIFFERENT_AMOUNT']);
const OCCURRENCES = new Set<string>(['FIRST', 'REPEAT']);
const SHA256_RE = /^[0-9a-f]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type DuplicateDeductionsFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class DuplicateDeductionsError extends Error {
  readonly kind: DuplicateDeductionsFailureKind;
  readonly correlationId: string | null;

  constructor(kind: DuplicateDeductionsFailureKind, correlationId: string | null) {
    super(duplicateDeductionsErrorMessage(kind));
    this.name = 'DuplicateDeductionsError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function duplicateDeductionsErrorMessage(kind: DuplicateDeductionsFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền chạy và xem kiểm toán khấu trừ lặp.';
    case 'not-found':
      return 'Không tìm thấy bản nhập bảng kê trong phạm vi tài khoản hãng được cấp.';
    case 'validation':
      return 'Yêu cầu kiểm tra khấu trừ lặp không hợp lệ.';
    case 'invalid':
      return 'Dữ liệu phát hiện khấu trừ lặp trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống kiểm toán khấu trừ lặp tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function decodeEntry(raw: unknown, index: number): CarrierStatementDeductionEntry {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'line_id',
      'row_number',
      'batch_ref',
      'reported_on',
      'amount_vnd',
      'raw_sha256',
      'occurrence',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.line_id) ||
    !isVnd(raw.row_number, 1) ||
    !(raw.batch_ref === null || typeof raw.batch_ref === 'string') ||
    !(
      raw.reported_on === null ||
      (typeof raw.reported_on === 'string' && DATE_RE.test(raw.reported_on))
    ) ||
    !isVnd(raw.amount_vnd, 1) ||
    typeof raw.raw_sha256 !== 'string' ||
    !SHA256_RE.test(raw.raw_sha256) ||
    typeof raw.occurrence !== 'string' ||
    !OCCURRENCES.has(raw.occurrence)
  ) {
    throw new Error('invalid');
  }
  if (index === 0 && raw.occurrence !== 'FIRST') throw new Error('invalid');
  if (index > 0 && raw.occurrence !== 'REPEAT') throw new Error('invalid');

  return {
    line_id: raw.line_id,
    row_number: raw.row_number,
    batch_ref: raw.batch_ref,
    reported_on: raw.reported_on,
    amount_vnd: raw.amount_vnd,
    raw_sha256: raw.raw_sha256,
    occurrence: raw.occurrence as CarrierStatementDeductionEntry['occurrence'],
  };
}

function decodeFinding(raw: unknown): CarrierStatementDeductionFinding {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'waybill',
      'fee_component',
      'kind',
      'occurrence_count',
      'charged_total_vnd',
      'suspected_repeat_vnd',
      'entries',
      'entries_truncated',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    typeof raw.waybill !== 'string' ||
    !raw.waybill.trim() ||
    typeof raw.fee_component !== 'string' ||
    !FEE_COMPONENTS.has(raw.fee_component) ||
    typeof raw.kind !== 'string' ||
    !FINDING_KINDS.has(raw.kind) ||
    !isVnd(raw.occurrence_count, 2) ||
    !isVnd(raw.charged_total_vnd, 0) ||
    !isVnd(raw.suspected_repeat_vnd, 0) ||
    raw.suspected_repeat_vnd > raw.charged_total_vnd ||
    !Array.isArray(raw.entries) ||
    raw.entries.length < 2 ||
    raw.entries.length > 20 ||
    typeof raw.entries_truncated !== 'boolean'
  ) {
    throw new Error('invalid');
  }

  return {
    waybill: raw.waybill,
    fee_component: raw.fee_component as CarrierStatementDeductionFinding['fee_component'],
    kind: raw.kind as CarrierStatementDeductionFinding['kind'],
    occurrence_count: raw.occurrence_count,
    charged_total_vnd: raw.charged_total_vnd,
    suspected_repeat_vnd: raw.suspected_repeat_vnd,
    entries: raw.entries.map((entry, idx) => decodeEntry(entry, idx)),
    entries_truncated: raw.entries_truncated,
  };
}

export function decodeDuplicateDeductions(raw: unknown): CarrierStatementDuplicateDeductions {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'import_id',
      'carrier_account_id',
      'revision',
      'import_status',
      'rule_version',
      'line_count',
      'scanned_line_count',
      'excluded_line_count',
      'finding_count',
      'suspected_repeat_total_vnd',
      'findings',
      'findings_truncated',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.import_id) ||
    !isUuidString(raw.carrier_account_id) ||
    !isVnd(raw.revision, 1) ||
    typeof raw.import_status !== 'string' ||
    !IMPORT_STATUSES.has(raw.import_status) ||
    !isVnd(raw.rule_version, 1) ||
    !isVnd(raw.line_count, 1) ||
    !isVnd(raw.scanned_line_count, 0) ||
    !isVnd(raw.excluded_line_count, 0) ||
    !isVnd(raw.finding_count, 0) ||
    !isVnd(raw.suspected_repeat_total_vnd, 0) ||
    !Array.isArray(raw.findings) ||
    raw.findings.length > 200 ||
    typeof raw.findings_truncated !== 'boolean'
  ) {
    throw new Error('invalid');
  }

  return {
    import_id: raw.import_id,
    carrier_account_id: raw.carrier_account_id,
    revision: raw.revision,
    import_status: raw.import_status as CarrierStatementDuplicateDeductions['import_status'],
    rule_version: raw.rule_version,
    line_count: raw.line_count,
    scanned_line_count: raw.scanned_line_count,
    excluded_line_count: raw.excluded_line_count,
    finding_count: raw.finding_count,
    suspected_repeat_total_vnd: raw.suspected_repeat_total_vnd,
    findings: raw.findings.map(decodeFinding),
    findings_truncated: raw.findings_truncated,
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

export async function fetchDuplicateDeductions(
  importId: string,
  signal?: AbortSignal
): Promise<{ report: CarrierStatementDuplicateDeductions; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new DuplicateDeductionsError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${duplicateDeductionsPath(importId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Request-Id': requestId,
      },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new DuplicateDeductionsError('unavailable', requestId);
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
      throw new DuplicateDeductionsError(
        code === 'SESSION_INVALID' ? 'stale-session' : 'session',
        cid
      );
    }
    if (res.status === 403) throw new DuplicateDeductionsError('forbidden', cid);
    if (res.status === 404) throw new DuplicateDeductionsError('not-found', cid);
    if (res.status === 400) throw new DuplicateDeductionsError('validation', cid);
    throw new DuplicateDeductionsError('unavailable', cid);
  }

  if (!isObject(body)) throw new DuplicateDeductionsError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      report: decodeDuplicateDeductions(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new DuplicateDeductionsError('invalid', requestId);
  }
}
