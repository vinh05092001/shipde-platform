import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  CodDrillDown,
  CodDrillDownEvidence,
  CodDrillDownMatchStatus,
  CodDrillDownRule,
  CodDrillDownSourceRow,
} from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  clientRequestId,
  closed,
  isLedgerEntry,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const codDrillDownPath = (shipmentId: string) =>
  `/api/v1/cod-ledger/${encodeURIComponent(shipmentId)}/drill-down`;

const MATCH_STATUSES = new Set<string>([
  'MATCHED_EXACT',
  'MATCHED_FUZZY',
  'UNMATCHED',
  'AMBIGUOUS',
]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type CodDrillDownFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class CodDrillDownError extends Error {
  readonly kind: CodDrillDownFailureKind;
  readonly correlationId: string | null;

  constructor(kind: CodDrillDownFailureKind, correlationId: string | null) {
    super(codDrillDownErrorMessage(kind));
    this.name = 'CodDrillDownError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function codDrillDownErrorMessage(kind: CodDrillDownFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền xem chi tiết truy xuất nguồn sổ COD.';
    case 'not-found':
      return 'Không tìm thấy dòng sổ COD tương ứng với vận đơn này trong phạm vi được phép.';
    case 'validation':
      return 'Yêu cầu truy xuất nguồn không hợp lệ.';
    case 'invalid':
      return 'Dữ liệu truy xuất nguồn sổ COD trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống đối soát tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function decodeRule(raw: unknown): CodDrillDownRule {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, ['rule_id', 'counted_match_status', 'counted_row_count', 'excluded_row_count'])
  ) {
    throw new Error('invalid');
  }
  if (
    raw.rule_id !== 'FEAT-COD-01/D5' ||
    raw.counted_match_status !== 'MATCHED_EXACT' ||
    !isVnd(raw.counted_row_count, 0) ||
    !isVnd(raw.excluded_row_count, 0)
  ) {
    throw new Error('invalid');
  }
  return {
    rule_id: 'FEAT-COD-01/D5',
    counted_match_status: 'MATCHED_EXACT',
    counted_row_count: raw.counted_row_count,
    excluded_row_count: raw.excluded_row_count,
  };
}

function decodeEvidence(raw: unknown): CodDrillDownEvidence {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'carrier_account_id',
      'period_start',
      'period_end',
      'file_sha256',
      'statement_status',
      'imported_at',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.period_start !== 'string' ||
    !DATE_RE.test(raw.period_start) ||
    typeof raw.period_end !== 'string' ||
    !DATE_RE.test(raw.period_end) ||
    typeof raw.file_sha256 !== 'string' ||
    !raw.file_sha256.trim() ||
    typeof raw.statement_status !== 'string' ||
    typeof raw.imported_at !== 'string'
  ) {
    throw new Error('invalid');
  }
  return {
    carrier_account_id: raw.carrier_account_id,
    period_start: raw.period_start,
    period_end: raw.period_end,
    file_sha256: raw.file_sha256,
    statement_status: raw.statement_status,
    imported_at: raw.imported_at,
  };
}

function decodeSourceRow(raw: unknown): CodDrillDownSourceRow {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'statement_row_id',
      'statement_id',
      'line_number',
      'tracking_code',
      'order_code',
      'fee_type',
      'cod_collected_vnd',
      'cod_paid_at',
      'match_status',
      'counted',
      'evidence',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.statement_row_id) ||
    !isUuidString(raw.statement_id) ||
    !isVnd(raw.line_number, 1) ||
    typeof raw.tracking_code !== 'string' ||
    !(raw.order_code === null || typeof raw.order_code === 'string') ||
    typeof raw.fee_type !== 'string' ||
    !isVnd(raw.cod_collected_vnd) ||
    !(
      raw.cod_paid_at === null ||
      (typeof raw.cod_paid_at === 'string' && DATE_RE.test(raw.cod_paid_at))
    ) ||
    typeof raw.match_status !== 'string' ||
    !MATCH_STATUSES.has(raw.match_status) ||
    typeof raw.counted !== 'boolean'
  ) {
    throw new Error('invalid');
  }
  if (raw.counted !== (raw.match_status === 'MATCHED_EXACT')) {
    throw new Error('invalid');
  }

  return {
    statement_row_id: raw.statement_row_id,
    statement_id: raw.statement_id,
    line_number: raw.line_number,
    tracking_code: raw.tracking_code,
    order_code: raw.order_code,
    fee_type: raw.fee_type,
    cod_collected_vnd: raw.cod_collected_vnd,
    cod_paid_at: raw.cod_paid_at,
    match_status: raw.match_status as CodDrillDownMatchStatus,
    counted: raw.counted,
    evidence: decodeEvidence(raw.evidence),
  };
}

export function decodeCodDrillDown(raw: unknown): CodDrillDown {
  if (!isObject(raw)) throw new Error('invalid');
  if (!closed(raw, ['summary', 'rule', 'source_rows', 'source_rows_truncated'])) {
    throw new Error('invalid');
  }
  if (
    !isLedgerEntry(raw.summary) ||
    !Array.isArray(raw.source_rows) ||
    raw.source_rows.length > 200 ||
    typeof raw.source_rows_truncated !== 'boolean'
  ) {
    throw new Error('invalid');
  }
  const rule = decodeRule(raw.rule);
  const sourceRows = raw.source_rows.map(decodeSourceRow);

  if (!raw.source_rows_truncated) {
    const countedInList = sourceRows.filter((row) => row.counted).length;
    const excludedInList = sourceRows.length - countedInList;
    if (countedInList !== rule.counted_row_count || excludedInList !== rule.excluded_row_count) {
      throw new Error('invalid');
    }
  }

  return {
    summary: raw.summary,
    rule,
    source_rows: sourceRows,
    source_rows_truncated: raw.source_rows_truncated,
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

export async function fetchCodLedgerDrillDown(
  shipmentId: string,
  signal?: AbortSignal,
  sessionToken?: string
): Promise<{ drillDown: CodDrillDown; correlationId: string }> {
  const token = sessionToken ?? storedSessionToken();
  if (!token) throw new CodDrillDownError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${codDrillDownPath(shipmentId)}`, {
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
    throw new CodDrillDownError('unavailable', requestId);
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
      throw new CodDrillDownError(code === 'SESSION_INVALID' ? 'stale-session' : 'session', cid);
    }
    if (res.status === 403) throw new CodDrillDownError('forbidden', cid);
    if (res.status === 404) throw new CodDrillDownError('not-found', cid);
    if (res.status === 400) throw new CodDrillDownError('validation', cid);
    throw new CodDrillDownError('unavailable', cid);
  }

  if (!isObject(body)) throw new CodDrillDownError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || !closed(body.meta, ['correlation_id'])) throw new Error('invalid');
    if (typeof body.meta.correlation_id !== 'string' || !body.meta.correlation_id.trim()) {
      throw new Error('invalid');
    }
    return {
      drillDown: decodeCodDrillDown(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new CodDrillDownError('invalid', requestId);
  }
}
