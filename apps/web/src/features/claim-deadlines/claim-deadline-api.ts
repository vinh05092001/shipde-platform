import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ClaimDeadline, ClaimDeadlineRecord } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const CLAIM_DEADLINE_PATH = '/api/v1/claims/deadline';
export const claimDeadlineRecordPath = (claimId: string) =>
  `/api/v1/claims/${encodeURIComponent(claimId)}/deadline`;

export type ClaimCarrier = ClaimDeadline['carrier_code'];
export type ClaimCategory = ClaimDeadline['claim_category'];
export type ClaimTrigger = ClaimDeadline['trigger_event'];
export type ClaimEvidence = ClaimDeadline['evidence_requirements'][number];
export type ClaimTriggerSource = ClaimDeadlineRecord['trigger_source'];

export const CLAIM_CARRIERS: readonly ClaimCarrier[] = [
  'GHN',
  'GHTK',
  'VIETTEL_POST',
  'JT',
] as const;

export const CLAIM_CATEGORIES: readonly ClaimCategory[] = [
  'LOST',
  'DAMAGED',
  'FEE',
  'COD',
] as const;

export const CLAIM_TRIGGERS: readonly ClaimTrigger[] = [
  'PICKED_UP',
  'DELIVERED',
  'RETURN_RECEIVED',
  'STATEMENT_RECEIVED',
] as const;

export const CLAIM_EVIDENCE_SET = new Set<string>([
  'PACKING_PHOTO',
  'PACKING_VIDEO',
  'INVOICE',
  'DELIVERY_PROOF',
  'RETURN_RECEIPT_PHOTO',
  'CARRIER_STATEMENT',
  'CORRESPONDENCE',
]);

const CARRIER_SET = new Set<string>(CLAIM_CARRIERS);
const CATEGORY_SET = new Set<string>(CLAIM_CATEGORIES);
const TRIGGER_SET = new Set<string>(CLAIM_TRIGGERS);
const TRIGGER_SOURCE_SET = new Set<string>(['SHIPMENT_EVENT', 'RETURN_RECORD', 'STATEMENT_IMPORT']);

export type ClaimDeadlineFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'rule-not-approved'
  | 'trigger-mismatch'
  | 'trigger-not-recorded'
  | 'invalid-state'
  | 'conflict'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class ClaimDeadlineError extends Error {
  readonly kind: ClaimDeadlineFailureKind;
  readonly correlationId: string | null;

  constructor(kind: ClaimDeadlineFailureKind, correlationId: string | null) {
    super(claimDeadlineErrorMessage(kind));
    this.name = 'ClaimDeadlineError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function claimDeadlineErrorMessage(kind: ClaimDeadlineFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền tra cứu hoặc ghi nhận hạn khiếu nại (cần quyền xác minh/nộp khiếu nại).';
    case 'not-found':
      return 'Không tìm thấy hồ sơ khiếu nại trong phạm vi cửa hàng của bạn.';
    case 'rule-not-approved':
      return 'Chưa có chính sách khiếu nại đã phê duyệt bao phủ hãng vận chuyển, loại khiếu nại và ngày phát sinh này.';
    case 'trigger-mismatch':
      return 'Sự kiện mốc tính hạn bạn chọn không khớp với sự kiện quy định trong chính sách đã phê duyệt.';
    case 'trigger-not-recorded':
      return 'Hồ sơ vận đơn/hoàn hàng/bảng kê chưa có mốc thời gian sự kiện để tính hạn khiếu nại.';
    case 'invalid-state':
      return 'Chỉ có thể tính và ghi nhận hạn khiếu nại cho hồ sơ đang ở trạng thái nháp.';
    case 'conflict':
      return 'Phát hiện nhiều hơn một chính sách đã phê duyệt trùng ngày hiệu lực. Không thể tự đoán hạn khiếu nại.';
    case 'validation':
      return 'Tham số tra cứu không hợp lệ. Vui lòng kiểm tra thời điểm sự kiện (từ năm 2000 trở đi, không ở tương lai).';
    case 'unavailable':
      return 'Máy chủ tạm thời bận. Vui lòng thử lại sau.';
    case 'invalid':
      return 'Phản hồi tính hạn khiếu nại từ máy chủ không đúng định dạng.';
  }
}

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
const LOCAL_DATETIME_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

function isDate(v: unknown): v is string {
  return typeof v === 'string' && DATE_RE.test(v);
}

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP_RE.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

/** Convert `<input type="datetime-local">` value into strict RFC 3339 with explicit +07:00 offset. */
export function localDateTimeToVietnamRfc3339(raw: string): string | null {
  const trimmed = raw.trim();
  const m = LOCAL_DATETIME_RE.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const dayNum = Number(m[3]);
  if (year < 2000) return null;
  const check = new Date(Date.UTC(year, month - 1, dayNum));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== dayNum
  ) {
    return null;
  }
  const sec = m[6] ?? '00';
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${sec}+07:00`;
}

const POLICY_KEYS = ['id', 'version', 'effective_from', 'effective_to'];
const DEADLINE_KEYS = [
  'carrier_code',
  'claim_category',
  'trigger_event',
  'trigger_occurred_at',
  'time_zone',
  'trigger_local_date',
  'deadline_days',
  'deadline_local_date',
  'deadline_at',
  'evidence_requirements',
  'policy',
];
const RECORD_KEYS = ['claim_id', 'deadline', 'trigger_source', 'expired', 'evaluated_at'];

export function decodeClaimDeadline(raw: unknown): ClaimDeadline | null {
  if (!isObject(raw) || !closed(raw, DEADLINE_KEYS)) return null;
  if (typeof raw.carrier_code !== 'string' || !CARRIER_SET.has(raw.carrier_code)) return null;
  if (typeof raw.claim_category !== 'string' || !CATEGORY_SET.has(raw.claim_category)) return null;
  if (typeof raw.trigger_event !== 'string' || !TRIGGER_SET.has(raw.trigger_event)) return null;
  if (!isTimestamp(raw.trigger_occurred_at)) return null;
  if (raw.time_zone !== 'Asia/Ho_Chi_Minh') return null;
  if (!isDate(raw.trigger_local_date) || !isDate(raw.deadline_local_date)) return null;
  if (
    typeof raw.deadline_days !== 'number' ||
    !Number.isSafeInteger(raw.deadline_days) ||
    raw.deadline_days < 1 ||
    raw.deadline_days > 365
  ) {
    return null;
  }
  if (!isTimestamp(raw.deadline_at)) return null;
  if (!Array.isArray(raw.evidence_requirements)) return null;
  for (const item of raw.evidence_requirements) {
    if (typeof item !== 'string' || !CLAIM_EVIDENCE_SET.has(item)) return null;
  }
  if (!isObject(raw.policy) || !closed(raw.policy, POLICY_KEYS)) return null;
  if (!isUuid(raw.policy.id)) return null;
  if (
    typeof raw.policy.version !== 'number' ||
    !Number.isSafeInteger(raw.policy.version) ||
    raw.policy.version < 1
  ) {
    return null;
  }
  if (!isDate(raw.policy.effective_from)) return null;
  if (raw.policy.effective_to !== null && !isDate(raw.policy.effective_to)) return null;

  return {
    carrier_code: raw.carrier_code as ClaimCarrier,
    claim_category: raw.claim_category as ClaimCategory,
    trigger_event: raw.trigger_event as ClaimTrigger,
    trigger_occurred_at: raw.trigger_occurred_at,
    time_zone: 'Asia/Ho_Chi_Minh',
    trigger_local_date: raw.trigger_local_date,
    deadline_days: raw.deadline_days,
    deadline_local_date: raw.deadline_local_date,
    deadline_at: raw.deadline_at,
    evidence_requirements: raw.evidence_requirements as ClaimEvidence[],
    policy: {
      id: raw.policy.id as string,
      version: raw.policy.version,
      effective_from: raw.policy.effective_from,
      effective_to: raw.policy.effective_to as string | null,
    },
  };
}

export function decodeClaimDeadlineRecord(raw: unknown): ClaimDeadlineRecord | null {
  if (!isObject(raw) || !closed(raw, RECORD_KEYS)) return null;
  if (!isUuid(raw.claim_id)) return null;
  const deadline = decodeClaimDeadline(raw.deadline);
  if (!deadline) return null;
  if (typeof raw.trigger_source !== 'string' || !TRIGGER_SOURCE_SET.has(raw.trigger_source)) {
    return null;
  }
  if (typeof raw.expired !== 'boolean') return null;
  if (!isTimestamp(raw.evaluated_at)) return null;

  return {
    claim_id: raw.claim_id as string,
    deadline,
    trigger_source: raw.trigger_source as ClaimTriggerSource,
    expired: raw.expired,
    evaluated_at: raw.evaluated_at,
  };
}

const readCorrelationId = (body: unknown): string | null =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const readErrorCode = (body: unknown): string | null =>
  isObject(body) && isObject(body.error) && typeof body.error.code === 'string'
    ? body.error.code
    : null;

function hasTriggerMismatchField(body: unknown): boolean {
  if (!isObject(body) || !isObject(body.error) || !Array.isArray(body.error.fields)) return false;
  return body.error.fields.some((item) => isObject(item) && item.code === 'TRIGGER_EVENT_MISMATCH');
}

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export interface ClaimDeadlineCalcResult {
  deadline: ClaimDeadline;
  correlationId: string | null;
}

export async function calculateClaimDeadline(
  token: string,
  params: {
    carrier_code: ClaimCarrier;
    claim_category: ClaimCategory;
    trigger_event: ClaimTrigger;
    trigger_occurred_at: string;
  },
  signal: AbortSignal
): Promise<ClaimDeadlineCalcResult> {
  if (storedSessionToken() !== token) {
    throw new ClaimDeadlineError('stale-session', null);
  }
  const qs = new URLSearchParams({
    carrier_code: params.carrier_code,
    claim_category: params.claim_category,
    trigger_event: params.trigger_event,
    trigger_occurred_at: params.trigger_occurred_at,
  });
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${CLAIM_DEADLINE_PATH}?${qs.toString()}`, {
      method: 'GET',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Correlation-Id': reqId,
      },
    });
  } catch {
    throw new ClaimDeadlineError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new ClaimDeadlineError('session', correlationId);
  if (response.status === 403) throw new ClaimDeadlineError('forbidden', correlationId);
  if (response.status === 422) throw new ClaimDeadlineError('rule-not-approved', correlationId);
  if (response.status === 409) throw new ClaimDeadlineError('conflict', correlationId);
  if (response.status === 400) {
    if (hasTriggerMismatchField(body) || readErrorCode(body) === 'TRIGGER_EVENT_MISMATCH') {
      throw new ClaimDeadlineError('trigger-mismatch', correlationId);
    }
    throw new ClaimDeadlineError('validation', correlationId);
  }
  if (response.status !== 200) throw new ClaimDeadlineError('unavailable', correlationId);

  const deadline = isObject(body) ? decodeClaimDeadline(body.data) : null;
  if (!deadline) throw new ClaimDeadlineError('invalid', correlationId);

  return { deadline, correlationId };
}

export interface ClaimDeadlineRecordResult {
  record: ClaimDeadlineRecord;
  changed: boolean;
  correlationId: string | null;
}

export async function recordClaimDeadline(
  token: string,
  claimId: string,
  signal: AbortSignal
): Promise<ClaimDeadlineRecordResult> {
  if (storedSessionToken() !== token) {
    throw new ClaimDeadlineError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    // A2 D14: POST /claims/{id}/deadline strictly forbids a request body.
    response = await fetch(`${API_BASE}${claimDeadlineRecordPath(claimId)}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Correlation-Id': reqId,
      },
    });
  } catch {
    throw new ClaimDeadlineError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new ClaimDeadlineError('session', correlationId);
  if (response.status === 403) throw new ClaimDeadlineError('forbidden', correlationId);
  if (response.status === 404) throw new ClaimDeadlineError('not-found', correlationId);
  if (response.status === 422) throw new ClaimDeadlineError('rule-not-approved', correlationId);
  if (response.status === 409) {
    const code = readErrorCode(body);
    if (code === 'CLAIM_TRIGGER_NOT_RECORDED') {
      throw new ClaimDeadlineError('trigger-not-recorded', correlationId);
    }
    if (code === 'INVALID_STATE_TRANSITION') {
      throw new ClaimDeadlineError('invalid-state', correlationId);
    }
    throw new ClaimDeadlineError('conflict', correlationId);
  }
  if (response.status === 400) throw new ClaimDeadlineError('validation', correlationId);
  if (response.status !== 200) throw new ClaimDeadlineError('unavailable', correlationId);

  const record = isObject(body) ? decodeClaimDeadlineRecord(body.data) : null;
  const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
  const changed = meta && typeof meta.changed === 'boolean' ? meta.changed : null;
  if (!record || changed === null) throw new ClaimDeadlineError('invalid', correlationId);

  return { record, changed, correlationId };
}
