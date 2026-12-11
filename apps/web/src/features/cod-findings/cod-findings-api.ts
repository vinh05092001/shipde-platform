import { sessionFetch as fetch } from '@/lib/session-transport';
import type { CodCheck, CodFinding, CodResultItem, CodResultPage } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  clientRequestId,
  closed,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const codFindingsPath = (importId: string) =>
  `/api/v1/carrier-statements/imports/${encodeURIComponent(importId)}/cod-findings`;

export type CodFindingOutcome = CodResultItem['outcome'];

const OUTCOMES = new Set<string>([
  'MATCHED',
  'COD_SHORT',
  'COD_OVER',
  'NO_SHIPMENT',
  'UNVERIFIABLE',
]);
const COMPARED_STATUSES = new Set<string>(['DELIVERED', 'RETURNED', 'CANCELLED']);

export type CodFindingsFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'import-not-staged'
  | 'check-not-run'
  | 'conflict'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class CodFindingsError extends Error {
  readonly kind: CodFindingsFailureKind;
  readonly correlationId: string | null;

  constructor(kind: CodFindingsFailureKind, correlationId: string | null) {
    super(codFindingsErrorMessage(kind));
    this.name = 'CodFindingsError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function codFindingsErrorMessage(kind: CodFindingsFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Tài khoản không có đủ quyền hoặc có vận đơn trong bảng kê nằm ngoài phạm vi chi nhánh/kho được cấp.';
    case 'not-found':
      return 'Không tìm thấy bản nhập bảng kê trong phạm vi tài khoản hãng được cấp.';
    case 'import-not-staged':
      return 'Bảng kê này chưa ở trạng thái cho phép đối chiếu COD. Kiểm tra lại bản nhập trước khi tiếp tục.';
    case 'check-not-run':
      return 'Bảng kê này chưa chạy đối chiếu COD. Hãy nhấn nút chạy kiểm tra lần đầu.';
    case 'conflict':
      return 'Có phiên kiểm tra COD đồng thời. Vui lòng thử lại sau giây lát.';
    case 'validation':
      return 'Tham số lọc hoặc con trỏ phân trang không hợp lệ.';
    case 'invalid':
      return 'Dữ liệu kết quả đối chiếu COD trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống đối chiếu COD tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function decodeCodFinding(raw: unknown): CodFinding {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'row_number',
      'waybill',
      'shipment_id',
      'shipment_status',
      'outcome',
      'carrier_cod_vnd',
      'expected_cod_vnd',
      'difference_vnd',
      'suspected_amount_vnd',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isVnd(raw.row_number, 1) ||
    typeof raw.waybill !== 'string' ||
    !isUuidString(raw.shipment_id) ||
    typeof raw.shipment_status !== 'string' ||
    !COMPARED_STATUSES.has(raw.shipment_status) ||
    (raw.outcome !== 'COD_SHORT' && raw.outcome !== 'COD_OVER') ||
    !isVnd(raw.carrier_cod_vnd, 0) ||
    !isVnd(raw.expected_cod_vnd, 0) ||
    !isVnd(raw.difference_vnd) ||
    !isVnd(raw.suspected_amount_vnd, 1)
  ) {
    throw new Error('invalid');
  }
  const diff = raw.carrier_cod_vnd - raw.expected_cod_vnd;
  if (raw.difference_vnd !== diff || raw.suspected_amount_vnd !== Math.abs(diff)) {
    throw new Error('invalid');
  }
  if (raw.outcome === 'COD_SHORT' && diff >= 0) throw new Error('invalid');
  if (raw.outcome === 'COD_OVER' && diff <= 0) throw new Error('invalid');

  return {
    row_number: raw.row_number,
    waybill: raw.waybill,
    shipment_id: raw.shipment_id,
    shipment_status: raw.shipment_status as CodFinding['shipment_status'],
    outcome: raw.outcome,
    carrier_cod_vnd: raw.carrier_cod_vnd,
    expected_cod_vnd: raw.expected_cod_vnd,
    difference_vnd: raw.difference_vnd,
    suspected_amount_vnd: raw.suspected_amount_vnd,
  };
}

export function decodeCodCheck(raw: unknown): CodCheck {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'import_id',
      'carrier_account_id',
      'line_count',
      'counts',
      'findings',
      'findings_truncated',
      'checked_by',
      'checked_at',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.import_id) ||
    !isUuidString(raw.carrier_account_id) ||
    !isVnd(raw.line_count, 1) ||
    !isObject(raw.counts) ||
    !Array.isArray(raw.findings) ||
    typeof raw.findings_truncated !== 'boolean' ||
    !isUuidString(raw.checked_by) ||
    typeof raw.checked_at !== 'string'
  ) {
    throw new Error('invalid');
  }
  const c = raw.counts;
  if (!closed(c, ['MATCHED', 'COD_SHORT', 'COD_OVER', 'NO_SHIPMENT', 'UNVERIFIABLE'])) {
    throw new Error('invalid');
  }
  if (
    !isVnd(c.MATCHED, 0) ||
    !isVnd(c.COD_SHORT, 0) ||
    !isVnd(c.COD_OVER, 0) ||
    !isVnd(c.NO_SHIPMENT, 0) ||
    !isVnd(c.UNVERIFIABLE, 0)
  ) {
    throw new Error('invalid');
  }
  return {
    import_id: raw.import_id,
    carrier_account_id: raw.carrier_account_id,
    line_count: raw.line_count,
    counts: {
      MATCHED: c.MATCHED,
      COD_SHORT: c.COD_SHORT,
      COD_OVER: c.COD_OVER,
      NO_SHIPMENT: c.NO_SHIPMENT,
      UNVERIFIABLE: c.UNVERIFIABLE,
    },
    findings: raw.findings.map(decodeCodFinding),
    findings_truncated: raw.findings_truncated,
    checked_by: raw.checked_by,
    checked_at: raw.checked_at,
  };
}

function decodeCodResultItem(raw: unknown): CodResultItem {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'row_number',
      'waybill',
      'shipment_id',
      'shipment_status',
      'outcome',
      'carrier_cod_vnd',
      'expected_cod_vnd',
      'difference_vnd',
      'suspected_amount_vnd',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isVnd(raw.row_number, 1) ||
    typeof raw.waybill !== 'string' ||
    !(raw.shipment_id === null || isUuidString(raw.shipment_id)) ||
    !(raw.shipment_status === null || typeof raw.shipment_status === 'string') ||
    typeof raw.outcome !== 'string' ||
    !OUTCOMES.has(raw.outcome) ||
    !isVnd(raw.carrier_cod_vnd, 0) ||
    !(raw.expected_cod_vnd === null || isVnd(raw.expected_cod_vnd, 0)) ||
    !(raw.difference_vnd === null || isVnd(raw.difference_vnd)) ||
    !(raw.suspected_amount_vnd === null || isVnd(raw.suspected_amount_vnd, 0))
  ) {
    throw new Error('invalid');
  }

  const compared =
    raw.outcome === 'MATCHED' || raw.outcome === 'COD_SHORT' || raw.outcome === 'COD_OVER';
  if (compared) {
    if (
      raw.expected_cod_vnd === null ||
      raw.difference_vnd === null ||
      raw.suspected_amount_vnd === null
    ) {
      throw new Error('invalid');
    }
    const diff = raw.carrier_cod_vnd - raw.expected_cod_vnd;
    if (raw.difference_vnd !== diff || raw.suspected_amount_vnd !== Math.abs(diff)) {
      throw new Error('invalid');
    }
    if (raw.outcome === 'MATCHED' && diff !== 0) throw new Error('invalid');
    if (raw.outcome === 'COD_SHORT' && diff >= 0) throw new Error('invalid');
    if (raw.outcome === 'COD_OVER' && diff <= 0) throw new Error('invalid');
  } else if (
    raw.expected_cod_vnd !== null ||
    raw.difference_vnd !== null ||
    raw.suspected_amount_vnd !== null
  ) {
    throw new Error('invalid');
  }

  return {
    row_number: raw.row_number,
    waybill: raw.waybill,
    shipment_id: raw.shipment_id,
    shipment_status: raw.shipment_status,
    outcome: raw.outcome as CodFindingOutcome,
    carrier_cod_vnd: raw.carrier_cod_vnd,
    expected_cod_vnd: raw.expected_cod_vnd,
    difference_vnd: raw.difference_vnd,
    suspected_amount_vnd: raw.suspected_amount_vnd,
  };
}

export function decodeCodResultPage(raw: unknown): CodResultPage {
  if (!isObject(raw)) throw new Error('invalid');
  if (!closed(raw, ['import_id', 'carrier_account_id', 'outcome', 'items', 'next_cursor'])) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.import_id) ||
    !isUuidString(raw.carrier_account_id) ||
    !(raw.outcome === null || (typeof raw.outcome === 'string' && OUTCOMES.has(raw.outcome))) ||
    !Array.isArray(raw.items) ||
    raw.items.length > 100 ||
    !(raw.next_cursor === null || typeof raw.next_cursor === 'string')
  ) {
    throw new Error('invalid');
  }
  return {
    import_id: raw.import_id,
    carrier_account_id: raw.carrier_account_id,
    outcome: raw.outcome as CodResultPage['outcome'],
    items: raw.items.map(decodeCodResultItem),
    next_cursor: raw.next_cursor,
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

function classifyError(status: number, body: unknown, fallbackCid: string): CodFindingsError {
  const { correlationId, code } = readEnvelopeMeta(body);
  const cid = correlationId || fallbackCid;
  if (status === 401) {
    return new CodFindingsError(code === 'SESSION_INVALID' ? 'stale-session' : 'session', cid);
  }
  if (status === 403) return new CodFindingsError('forbidden', cid);
  if (status === 404) return new CodFindingsError('not-found', cid);
  if (status === 409) {
    if (code === 'IMPORT_NOT_STAGED') return new CodFindingsError('import-not-staged', cid);
    if (code === 'COD_CHECK_NOT_RUN') return new CodFindingsError('check-not-run', cid);
    return new CodFindingsError('conflict', cid);
  }
  if (status === 400) return new CodFindingsError('validation', cid);
  return new CodFindingsError('unavailable', cid);
}

export async function runStatementCodCheck(
  importId: string,
  signal?: AbortSignal
): Promise<{ check: CodCheck; created: boolean; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new CodFindingsError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${codFindingsPath(importId)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Correlation-Id': requestId,
      },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new CodFindingsError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200 && res.status !== 201) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new CodFindingsError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      check: decodeCodCheck(body.data),
      created: res.status === 201,
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new CodFindingsError('invalid', requestId);
  }
}

export async function fetchStatementCodFindings(
  importId: string,
  options: { outcome?: CodFindingOutcome | null; limit?: number; cursor?: string | null } = {},
  signal?: AbortSignal
): Promise<{ page: CodResultPage; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new CodFindingsError('session', null);

  const params = new URLSearchParams({ limit: String(options.limit ?? 50) });
  if (options.outcome) params.set('outcome', options.outcome);
  if (options.cursor) params.set('cursor', options.cursor);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${codFindingsPath(importId)}?${params.toString()}`, {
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
    throw new CodFindingsError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new CodFindingsError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      page: decodeCodResultPage(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new CodFindingsError('invalid', requestId);
  }
}
