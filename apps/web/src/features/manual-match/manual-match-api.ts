import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  CarrierStatementLineLinkInput,
  CarrierStatementLineMatch,
  CarrierStatementLineUnlinkInput,
  ManualMatchQueueItem,
  ManualMatchQueuePage,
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

export const matchQueuePath = (importId: string) =>
  `/api/v1/carrier-statements/imports/${encodeURIComponent(importId)}/match-queue`;
export const linkLinePath = (lineId: string) =>
  `/api/v1/carrier-statement-lines/${encodeURIComponent(lineId)}/matches`;
export const unlinkMatchPath = (matchId: string) =>
  `/api/v1/carrier-statement-line-matches/${encodeURIComponent(matchId)}/unlink`;

const QUEUE_STATES = new Set<string>(['OPEN', 'LINKED']);
const LINE_STATUSES = new Set<string>(['VALID', 'WARNING']);
const AUTO_STATUSES = new Set<string>(['MATCHED', 'NO_MATCH', 'AMBIGUOUS']);
const AUTO_REASONS = new Set<string>([
  'NO_CANDIDATE',
  'NO_SOURCE_ORDER_ID',
  'AMBIGUOUS_CANDIDATES',
]);
const MATCH_STATUSES = new Set<string>(['LINKED', 'UNLINKED']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type ManualMatchFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'import-not-staged'
  | 'line-not-matchable'
  | 'line-already-linked'
  | 'conflict'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class ManualMatchError extends Error {
  readonly kind: ManualMatchFailureKind;
  readonly correlationId: string | null;

  constructor(kind: ManualMatchFailureKind, correlationId: string | null) {
    super(manualMatchErrorMessage(kind));
    this.name = 'ManualMatchError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function manualMatchErrorMessage(kind: ManualMatchFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền truy cập và thao tác hàng đợi khớp thủ công.';
    case 'not-found':
      return 'Không tìm thấy bản nhập, dòng bảng kê hoặc liên kết trong phạm vi được cấp.';
    case 'import-not-staged':
      return 'Bản nhập đang ở trạng thái BLOCKED nên không thể mở hàng đợi khớp thủ công.';
    case 'line-not-matchable':
      return 'Dòng bảng kê này không đủ điều kiện khớp thủ công (chỉ khớp dòng VALID/WARNING của bản nhập STAGED).';
    case 'line-already-linked':
      return 'Dòng bảng kê này đã có liên kết thủ công đang hoạt động với một vận đơn khác. Hãy hủy liên kết trước khi gán lại.';
    case 'conflict':
      return 'Có thao tác đồng thời trên dòng bảng kê. Vui lòng tải lại hàng đợi rồi thử lại.';
    case 'validation':
      return 'Mã vận đơn không hợp lệ (hoặc khác tài khoản hãng/ngoài phạm vi kho) hoặc lý do chưa đạt yêu cầu.';
    case 'invalid':
      return 'Dữ liệu hàng đợi khớp thủ công trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống khớp thủ công tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

/** D5 reason rule: NFC-normalized, trimmed, 3..500 code points, no Cc other than tab/LF/CR. */
export function validateMatchReason(raw: string): { reason: string } | { error: string } {
  const normalized = raw.normalize('NFC').trim();
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    const allowedControl = code === 0x09 || code === 0x0a || code === 0x0d;
    const isControl = (code <= 0x1f && !allowedControl) || (code >= 0x7f && code <= 0x9f);
    if (isControl) {
      return { error: 'Lý do không được chứa ký tự điều khiển ngoài tab và xuống dòng.' };
    }
  }
  const count = Array.from(normalized).length;
  if (count < 3 || count > 500) {
    return { error: 'Lý do bắt buộc dài từ 3 đến 500 ký tự.' };
  }
  return { reason: normalized };
}

export function buildLinkInput(
  shipmentId: string,
  reason: string
): { input: CarrierStatementLineLinkInput } | { error: string } {
  const cleanShipment = shipmentId.trim();
  if (!isUuid(cleanShipment)) {
    return { error: 'Nhập đúng mã định danh của vận đơn cần liên kết.' };
  }
  const checked = validateMatchReason(reason);
  if ('error' in checked) return checked;
  return { input: { shipment_id: cleanShipment, reason: checked.reason } };
}

export function buildUnlinkInput(
  reason: string
): { input: CarrierStatementLineUnlinkInput } | { error: string } {
  const checked = validateMatchReason(reason);
  if ('error' in checked) return checked;
  return { input: { reason: checked.reason } };
}

function decodeQueueItem(raw: unknown): ManualMatchQueueItem {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'line_id',
      'row_number',
      'status',
      'waybill',
      'source_order_id',
      'batch_ref',
      'reported_on',
      'auto_match',
      'active_match',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.line_id) ||
    !isVnd(raw.row_number, 1) ||
    typeof raw.status !== 'string' ||
    !LINE_STATUSES.has(raw.status) ||
    !(raw.waybill === null || typeof raw.waybill === 'string') ||
    !(raw.source_order_id === null || typeof raw.source_order_id === 'string') ||
    !(raw.batch_ref === null || typeof raw.batch_ref === 'string') ||
    !(
      raw.reported_on === null ||
      (typeof raw.reported_on === 'string' && DATE_RE.test(raw.reported_on))
    )
  ) {
    throw new Error('invalid');
  }

  let autoMatch: ManualMatchQueueItem['auto_match'] = null;
  if (raw.auto_match !== null) {
    if (!isObject(raw.auto_match) || !closed(raw.auto_match, ['status', 'reason'])) {
      throw new Error('invalid');
    }
    if (
      typeof raw.auto_match.status !== 'string' ||
      !AUTO_STATUSES.has(raw.auto_match.status) ||
      !(
        raw.auto_match.reason === null ||
        (typeof raw.auto_match.reason === 'string' && AUTO_REASONS.has(raw.auto_match.reason))
      )
    ) {
      throw new Error('invalid');
    }
    autoMatch = {
      status: raw.auto_match.status as NonNullable<ManualMatchQueueItem['auto_match']>['status'],
      reason: raw.auto_match.reason as NonNullable<ManualMatchQueueItem['auto_match']>['reason'],
    };
  }

  let activeMatch: ManualMatchQueueItem['active_match'] = null;
  if (raw.active_match !== null) {
    if (
      !isObject(raw.active_match) ||
      !closed(raw.active_match, [
        'id',
        'shipment_id',
        'shipment_in_scope',
        'link_reason',
        'linked_by',
        'linked_at',
      ])
    ) {
      throw new Error('invalid');
    }
    const am = raw.active_match;
    if (
      !isUuidString(am.id) ||
      !(am.shipment_id === null || isUuidString(am.shipment_id)) ||
      typeof am.shipment_in_scope !== 'boolean' ||
      typeof am.link_reason !== 'string' ||
      !isUuidString(am.linked_by) ||
      typeof am.linked_at !== 'string'
    ) {
      throw new Error('invalid');
    }
    if (!am.shipment_in_scope && am.shipment_id !== null) throw new Error('invalid');
    activeMatch = {
      id: am.id,
      shipment_id: am.shipment_id,
      shipment_in_scope: am.shipment_in_scope,
      link_reason: am.link_reason,
      linked_by: am.linked_by,
      linked_at: am.linked_at,
    };
  }

  return {
    line_id: raw.line_id,
    row_number: raw.row_number,
    status: raw.status as ManualMatchQueueItem['status'],
    waybill: raw.waybill,
    source_order_id: raw.source_order_id,
    batch_ref: raw.batch_ref,
    reported_on: raw.reported_on,
    auto_match: autoMatch,
    active_match: activeMatch,
  };
}

export function decodeManualMatchQueuePage(raw: unknown): ManualMatchQueuePage {
  if (!isObject(raw)) throw new Error('invalid');
  if (!closed(raw, ['import_id', 'carrier_account_id', 'state', 'items', 'next_cursor'])) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.import_id) ||
    !isUuidString(raw.carrier_account_id) ||
    typeof raw.state !== 'string' ||
    !QUEUE_STATES.has(raw.state) ||
    !Array.isArray(raw.items) ||
    raw.items.length > 100 ||
    !(raw.next_cursor === null || typeof raw.next_cursor === 'string')
  ) {
    throw new Error('invalid');
  }
  return {
    import_id: raw.import_id,
    carrier_account_id: raw.carrier_account_id,
    state: raw.state as ManualMatchQueuePage['state'],
    items: raw.items.map(decodeQueueItem),
    next_cursor: raw.next_cursor,
  };
}

export function decodeCarrierStatementLineMatch(raw: unknown): CarrierStatementLineMatch {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'id',
      'line_id',
      'import_id',
      'carrier_account_id',
      'shipment_id',
      'status',
      'link_reason',
      'linked_by',
      'linked_at',
      'unlink_reason',
      'unlinked_by',
      'unlinked_at',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.id) ||
    !isUuidString(raw.line_id) ||
    !isUuidString(raw.import_id) ||
    !isUuidString(raw.carrier_account_id) ||
    !isUuidString(raw.shipment_id) ||
    typeof raw.status !== 'string' ||
    !MATCH_STATUSES.has(raw.status) ||
    typeof raw.link_reason !== 'string' ||
    !isUuidString(raw.linked_by) ||
    typeof raw.linked_at !== 'string' ||
    !(raw.unlink_reason === null || typeof raw.unlink_reason === 'string') ||
    !(raw.unlinked_by === null || isUuidString(raw.unlinked_by)) ||
    !(raw.unlinked_at === null || typeof raw.unlinked_at === 'string')
  ) {
    throw new Error('invalid');
  }
  if (
    raw.status === 'LINKED' &&
    (raw.unlink_reason !== null || raw.unlinked_by !== null || raw.unlinked_at !== null)
  ) {
    throw new Error('invalid');
  }
  if (
    raw.status === 'UNLINKED' &&
    (raw.unlink_reason === null || raw.unlinked_by === null || raw.unlinked_at === null)
  ) {
    throw new Error('invalid');
  }

  return {
    id: raw.id,
    line_id: raw.line_id,
    import_id: raw.import_id,
    carrier_account_id: raw.carrier_account_id,
    shipment_id: raw.shipment_id,
    status: raw.status as CarrierStatementLineMatch['status'],
    link_reason: raw.link_reason,
    linked_by: raw.linked_by,
    linked_at: raw.linked_at,
    unlink_reason: raw.unlink_reason,
    unlinked_by: raw.unlinked_by,
    unlinked_at: raw.unlinked_at,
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

function classifyError(status: number, body: unknown, fallbackCid: string): ManualMatchError {
  const { correlationId, code } = readEnvelopeMeta(body);
  const cid = correlationId || fallbackCid;
  if (status === 401) {
    return new ManualMatchError(code === 'SESSION_INVALID' ? 'stale-session' : 'session', cid);
  }
  if (status === 403) return new ManualMatchError('forbidden', cid);
  if (status === 404) return new ManualMatchError('not-found', cid);
  if (status === 409) {
    if (code === 'IMPORT_NOT_STAGED') return new ManualMatchError('import-not-staged', cid);
    if (code === 'LINE_NOT_MATCHABLE') return new ManualMatchError('line-not-matchable', cid);
    if (code === 'LINE_ALREADY_LINKED') return new ManualMatchError('line-already-linked', cid);
    return new ManualMatchError('conflict', cid);
  }
  if (status === 400) return new ManualMatchError('validation', cid);
  return new ManualMatchError('unavailable', cid);
}

export async function fetchManualMatchQueue(
  importId: string,
  options: { state: 'OPEN' | 'LINKED'; limit?: number; cursor?: string | null },
  signal?: AbortSignal,
  sessionToken?: string
): Promise<{ page: ManualMatchQueuePage; correlationId: string }> {
  const token = sessionToken ?? storedSessionToken();
  if (!token) throw new ManualMatchError('session', null);

  const params = new URLSearchParams({
    state: options.state,
    limit: String(options.limit ?? 50),
  });
  if (options.cursor) params.set('cursor', options.cursor);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${matchQueuePath(importId)}?${params.toString()}`, {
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
    throw new ManualMatchError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new ManualMatchError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      page: decodeManualMatchQueuePage(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new ManualMatchError('invalid', requestId);
  }
}

export async function linkStatementLine(
  lineId: string,
  input: CarrierStatementLineLinkInput,
  signal?: AbortSignal,
  sessionToken?: string
): Promise<{ match: CarrierStatementLineMatch; replayed: boolean; correlationId: string }> {
  const token = sessionToken ?? storedSessionToken();
  if (!token) throw new ManualMatchError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${linkLinePath(lineId)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Correlation-Id': requestId,
      },
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ManualMatchError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200 && res.status !== 201) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new ManualMatchError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      match: decodeCarrierStatementLineMatch(body.data),
      replayed: res.status === 200,
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new ManualMatchError('invalid', requestId);
  }
}

export async function unlinkStatementLineMatch(
  matchId: string,
  input: CarrierStatementLineUnlinkInput,
  signal?: AbortSignal,
  sessionToken?: string
): Promise<{ match: CarrierStatementLineMatch; correlationId: string }> {
  const token = sessionToken ?? storedSessionToken();
  if (!token) throw new ManualMatchError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${unlinkMatchPath(matchId)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Correlation-Id': requestId,
      },
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ManualMatchError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new ManualMatchError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      match: decodeCarrierStatementLineMatch(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new ManualMatchError('invalid', requestId);
  }
}
