import { sessionFetch as fetch } from '@/lib/session-transport';
import type { SettlementThreshold, SettlementThresholdInput } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  clientRequestId,
  closed,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const MAX_THRESHOLD_VND = 1_000_000_000_000;
export const LIST_PATH = '/api/v1/policies/settlement-thresholds';
export const EFFECTIVE_PATH = '/api/v1/policies/settlement-thresholds/effective';
export const approveThresholdPath = (id: string) =>
  `/api/v1/policies/settlement-thresholds/${encodeURIComponent(id)}/approve`;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STATUS_SET = new Set<string>(['DRAFT', 'APPROVED']);

export type ThresholdFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'self-review-forbidden'
  | 'not-found'
  | 'effective-date-taken'
  | 'invalid-state-transition'
  | 'conflict'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class SettlementThresholdError extends Error {
  readonly kind: ThresholdFailureKind;
  readonly correlationId: string | null;

  constructor(kind: ThresholdFailureKind, correlationId: string | null) {
    super(thresholdErrorMessage(kind));
    this.name = 'SettlementThresholdError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function thresholdErrorMessage(kind: ThresholdFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'self-review-forbidden':
      return 'Người lập bản nháp không thể tự phê duyệt ngưỡng chuyển khoản của chính mình (DEC-013).';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền thực hiện thao tác này trên ngưỡng chuyển khoản.';
    case 'not-found':
      return 'Không tìm thấy phiên bản ngưỡng chuyển khoản trong phạm vi tài khoản hãng được cấp.';
    case 'effective-date-taken':
      return 'Tài khoản hãng đã có một phiên bản APPROVED dùng cùng ngày hiệu lực này.';
    case 'invalid-state-transition':
      return 'Chỉ phiên bản ở trạng thái DRAFT mới có thể phê duyệt.';
    case 'conflict':
      return 'Phiên bản vừa được cập nhật đồng thời. Vui lòng tải lại rồi thử lại.';
    case 'validation':
      return 'Thông tin ngưỡng chuyển khoản chưa hợp lệ hoặc tài khoản hãng nằm ngoài phạm vi.';
    case 'invalid':
      return 'Dữ liệu ngưỡng chuyển khoản trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống chính sách ngưỡng chuyển khoản tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

export function isValidCalendarDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export function buildSettlementThresholdInput(form: {
  carrierAccountId: string;
  minimumRemittanceVnd: string;
  sourceReference: string;
  effectiveFrom: string;
}): { input: SettlementThresholdInput } | { error: string } {
  const carrierAccountId = form.carrierAccountId.trim();
  if (!isUuid(carrierAccountId)) {
    return { error: 'Hãy chọn tài khoản hãng vận chuyển hoặc nhập mã tài khoản hợp lệ.' };
  }

  const rawAmount = form.minimumRemittanceVnd.trim();
  if (!/^\d+$/.test(rawAmount)) {
    return {
      error:
        'Ngưỡng chuyển khoản tối thiểu phải là số nguyên VND không âm (không nhập số thập phân).',
    };
  }
  const amount = Number(rawAmount);
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_THRESHOLD_VND) {
    return { error: 'Ngưỡng chuyển khoản phải nằm trong khoảng 0 đến 1.000.000.000.000 ₫.' };
  }

  if (hasControlCharacters(form.sourceReference)) {
    return { error: 'Tham chiếu hợp đồng không được chứa ký tự điều khiển.' };
  }
  const sourceReference = form.sourceReference.trim();
  const codePoints = Array.from(sourceReference).length;
  if (codePoints === 0 || codePoints > 512) {
    return { error: 'Tham chiếu hợp đồng bắt buộc nhập và tối đa 512 ký tự.' };
  }

  const effectiveFrom = form.effectiveFrom.trim();
  if (!isValidCalendarDate(effectiveFrom)) {
    return { error: 'Ngày hiệu lực phải là ngày lịch hợp lệ dạng YYYY-MM-DD.' };
  }

  return {
    input: {
      carrier_account_id: carrierAccountId,
      minimum_remittance_vnd: amount,
      source_reference: sourceReference,
      effective_from: effectiveFrom,
    },
  };
}

export function decodeSettlementThreshold(raw: unknown): SettlementThreshold {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'id',
      'carrier_account_id',
      'version',
      'status',
      'minimum_remittance_vnd',
      'source_reference',
      'effective_from',
      'created_by',
      'created_at',
      'approved_by',
      'approved_at',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.id) ||
    !isUuidString(raw.carrier_account_id) ||
    !isVnd(raw.version, 1) ||
    typeof raw.status !== 'string' ||
    !STATUS_SET.has(raw.status) ||
    !isVnd(raw.minimum_remittance_vnd, 0) ||
    raw.minimum_remittance_vnd > MAX_THRESHOLD_VND ||
    typeof raw.source_reference !== 'string' ||
    typeof raw.effective_from !== 'string' ||
    !isValidCalendarDate(raw.effective_from) ||
    !isUuidString(raw.created_by) ||
    typeof raw.created_at !== 'string' ||
    !(raw.approved_by === null || isUuidString(raw.approved_by)) ||
    !(raw.approved_at === null || typeof raw.approved_at === 'string')
  ) {
    throw new Error('invalid');
  }
  if (raw.status === 'DRAFT' && (raw.approved_by !== null || raw.approved_at !== null)) {
    throw new Error('invalid');
  }
  if (raw.status === 'APPROVED' && (raw.approved_by === null || raw.approved_at === null)) {
    throw new Error('invalid');
  }

  return {
    id: raw.id,
    carrier_account_id: raw.carrier_account_id,
    version: raw.version,
    status: raw.status as SettlementThreshold['status'],
    minimum_remittance_vnd: raw.minimum_remittance_vnd,
    source_reference: raw.source_reference,
    effective_from: raw.effective_from,
    created_by: raw.created_by,
    created_at: raw.created_at,
    approved_by: raw.approved_by,
    approved_at: raw.approved_at,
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

function classifyError(
  status: number,
  body: unknown,
  fallbackCid: string
): SettlementThresholdError {
  const { correlationId, code } = readEnvelopeMeta(body);
  const cid = correlationId || fallbackCid;
  if (status === 401) {
    return new SettlementThresholdError(
      code === 'SESSION_INVALID' ? 'stale-session' : 'session',
      cid
    );
  }
  if (status === 403) {
    if (code === 'SELF_REVIEW_FORBIDDEN') {
      return new SettlementThresholdError('self-review-forbidden', cid);
    }
    return new SettlementThresholdError('forbidden', cid);
  }
  if (status === 404) return new SettlementThresholdError('not-found', cid);
  if (status === 409) {
    if (code === 'EFFECTIVE_DATE_TAKEN') {
      return new SettlementThresholdError('effective-date-taken', cid);
    }
    if (code === 'INVALID_STATE_TRANSITION') {
      return new SettlementThresholdError('invalid-state-transition', cid);
    }
    return new SettlementThresholdError('conflict', cid);
  }
  if (status === 400) return new SettlementThresholdError('validation', cid);
  return new SettlementThresholdError('unavailable', cid);
}

export async function listSettlementThresholds(
  options: { carrierAccountId?: string; page?: number; pageSize?: number } = {},
  signal?: AbortSignal
): Promise<{
  items: SettlementThreshold[];
  page: number;
  pageSize: number;
  correlationId: string;
}> {
  const token = storedSessionToken();
  if (!token) throw new SettlementThresholdError('session', null);

  const params = new URLSearchParams();
  if (options.carrierAccountId) params.set('carrier_account_id', options.carrierAccountId);
  params.set('page', String(options.page ?? 1));
  params.set('page_size', String(options.pageSize ?? 50));

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${LIST_PATH}?${params.toString()}`, {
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
    throw new SettlementThresholdError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new SettlementThresholdError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!Array.isArray(body.data) || !isObject(body.meta)) throw new Error('invalid');
    if (!closed(body.meta, ['correlation_id', 'page', 'page_size'])) throw new Error('invalid');
    if (
      typeof body.meta.correlation_id !== 'string' ||
      !body.meta.correlation_id.trim() ||
      !isVnd(body.meta.page, 1) ||
      !isVnd(body.meta.page_size, 1)
    ) {
      throw new Error('invalid');
    }
    return {
      items: body.data.map(decodeSettlementThreshold),
      page: body.meta.page,
      pageSize: body.meta.page_size,
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new SettlementThresholdError('invalid', requestId);
  }
}

export async function createSettlementThreshold(
  input: SettlementThresholdInput,
  signal?: AbortSignal
): Promise<{ item: SettlementThreshold; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new SettlementThresholdError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${LIST_PATH}`, {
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
    throw new SettlementThresholdError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 201) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new SettlementThresholdError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      item: decodeSettlementThreshold(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new SettlementThresholdError('invalid', requestId);
  }
}

export async function approveSettlementThreshold(
  id: string,
  signal?: AbortSignal
): Promise<{ item: SettlementThreshold; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new SettlementThresholdError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${approveThresholdPath(id)}`, {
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
    throw new SettlementThresholdError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new SettlementThresholdError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      item: decodeSettlementThreshold(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new SettlementThresholdError('invalid', requestId);
  }
}

export async function fetchEffectiveSettlementThreshold(
  carrierAccountId: string,
  onDate: string,
  signal?: AbortSignal
): Promise<{ item: SettlementThreshold | null; correlationId: string }> {
  const token = storedSessionToken();
  if (!token) throw new SettlementThresholdError('session', null);

  const params = new URLSearchParams({
    carrier_account_id: carrierAccountId,
    on: onDate,
  });

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${EFFECTIVE_PATH}?${params.toString()}`, {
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
    throw new SettlementThresholdError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) throw classifyError(res.status, body, requestId);

  if (!isObject(body)) throw new SettlementThresholdError('invalid', requestId);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') {
      throw new Error('invalid');
    }
    if (!body.meta.correlation_id.trim()) throw new Error('invalid');
    return {
      item: body.data === null ? null : decodeSettlementThreshold(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new SettlementThresholdError('invalid', requestId);
  }
}
