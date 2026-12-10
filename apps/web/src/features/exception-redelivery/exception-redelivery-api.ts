import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  ExceptionRedelivery,
  ExceptionRedeliveryCloseInput,
  ExceptionRedeliveryInput,
  ExceptionRedeliveryStepInput,
} from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  closed,
  clientRequestId,
  isObject,
  isUuid,
  isVnd,
  oneOf,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const REDELIVERY_PATHS = ['CARRIER_COMMAND', 'MANUAL_CHECKLIST'] as const;
export const REDELIVERY_STATUSES = [
  'PENDING_DISPATCH',
  'CHECKLIST_OPEN',
  'CHECKLIST_DONE',
] as const;
export const CAPABILITY_OUTCOMES = [
  'UNSUPPORTED',
  'PARTNER_CONFIRMATION_REQUIRED',
  'TEMPORARILY_UNAVAILABLE',
] as const;
export const CHECKLIST_STEPS = [
  'CONTACT_CARRIER',
  'CONFIRM_RECIPIENT',
  'RECORD_CARRIER_REFERENCE',
  'MONITOR_NEXT_ATTEMPT',
] as const;
export const CASE_STATUSES = [
  'OPEN',
  'ASSIGNED',
  'CONTACTING',
  'WAITING_CUSTOMER',
  'REATTEMPT_REQUESTED',
  'WAITING_REATTEMPT',
  'RESCUED',
  'RETURNING',
  'RETURNED',
  'UNRESOLVED',
] as const;

export const CAPABILITY_REFUSAL_LABELS: Record<
  Exclude<ExceptionRedelivery['capability_outcome'], null>,
  string
> = {
  UNSUPPORTED: 'Hãng chưa hỗ trợ lệnh giao lại qua API',
  PARTNER_CONFIRMATION_REQUIRED: 'Tính năng giao lại cần xác nhận từ đối tác vận chuyển',
  TEMPORARILY_UNAVAILABLE: 'Kênh kết nối giao lại của hãng đang tạm gián đoạn',
};

export const STEP_FALLBACK_LABELS: Record<ExceptionRedeliveryStepInput['step'], string> = {
  CONTACT_CARRIER: 'Liên hệ tổng đài / bưu cục hãng vận chuyển',
  CONFIRM_RECIPIENT: 'Xác nhận thời gian và địa chỉ nhận với khách',
  RECORD_CARRIER_REFERENCE: 'Ghi nhận mã phiếu / mã yêu cầu từ hãng',
  MONITOR_NEXT_ATTEMPT: 'Theo dõi lượt phát tiếp theo trên hành trình',
};

const REDELIVERY_KEYS = [
  'id',
  'case_id',
  'path',
  'status',
  'capability_outcome',
  'version',
  'checklist',
  'carrier_reference',
  'closed_at',
  'case_status',
  'case_version',
  'created_at',
  'replayed',
];

const STEP_ITEM_KEYS = ['code', 'label', 'done'];

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

function isStepItem(v: unknown): v is ExceptionRedelivery['checklist'][number] {
  return (
    isObject(v) &&
    closed(v, STEP_ITEM_KEYS) &&
    oneOf(CHECKLIST_STEPS, v.code) &&
    typeof v.label === 'string' &&
    v.label.trim() !== '' &&
    typeof v.done === 'boolean'
  );
}

export function isExceptionRedelivery(v: unknown): v is ExceptionRedelivery {
  if (
    !isObject(v) ||
    !closed(v, REDELIVERY_KEYS) ||
    !isUuid(v.id) ||
    !isUuid(v.case_id) ||
    !oneOf(REDELIVERY_PATHS, v.path) ||
    !oneOf(REDELIVERY_STATUSES, v.status) ||
    (v.capability_outcome !== null && !oneOf(CAPABILITY_OUTCOMES, v.capability_outcome)) ||
    !isVnd(v.version, 1) ||
    !Array.isArray(v.checklist) ||
    !v.checklist.every(isStepItem) ||
    (v.carrier_reference !== null && typeof v.carrier_reference !== 'string') ||
    (v.closed_at !== null && !isTimestamp(v.closed_at)) ||
    !oneOf(CASE_STATUSES, v.case_status) ||
    !isVnd(v.case_version, 1) ||
    !isTimestamp(v.created_at) ||
    typeof v.replayed !== 'boolean'
  ) {
    return false;
  }
  if (v.path === 'CARRIER_COMMAND') {
    return (
      v.status === 'PENDING_DISPATCH' &&
      v.capability_outcome === null &&
      v.checklist.length === 0 &&
      v.carrier_reference === null &&
      v.closed_at === null
    );
  }
  return (
    (v.status === 'CHECKLIST_OPEN' || v.status === 'CHECKLIST_DONE') &&
    v.capability_outcome !== null &&
    v.checklist.length === CHECKLIST_STEPS.length &&
    (v.status === 'CHECKLIST_DONE' ? v.closed_at !== null : v.closed_at === null)
  );
}

export function decodeExceptionRedelivery(
  body: unknown
): { redelivery: ExceptionRedelivery; correlationId: string } | null {
  if (
    !isObject(body) ||
    !closed(body, ['data', 'meta']) ||
    !isObject(body.meta) ||
    typeof body.meta.correlation_id !== 'string' ||
    body.meta.correlation_id.trim() === ''
  ) {
    return null;
  }
  if (!isExceptionRedelivery(body.data)) return null;
  return { redelivery: body.data, correlationId: body.meta.correlation_id };
}

export function parsePositiveVersion(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^[1-9]\d{0,9}$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) && num >= 1 && num <= 2147483647 ? num : null;
}

const metaId = (body: unknown) =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const errorObj = (body: unknown) => (isObject(body) && isObject(body.error) ? body.error : null);

export type RedeliveryFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'already-open'
  | 'version-conflict'
  | 'not-applicable'
  | 'case-closed'
  | 'checklist-incomplete'
  | 'step-already-done'
  | 'version-exhausted'
  | 'conflict'
  | 'validation'
  | 'unavailable';

const FAILURE_MESSAGES: Record<RedeliveryFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  'stale-session': 'Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.',
  forbidden: 'Vai trò hoặc phạm vi kho của bạn chưa được cấp quyền yêu cầu giao lại cho ca này.',
  'not-found': 'Không tìm thấy ca ngoại lệ hoặc yêu cầu giao lại trong phạm vi của bạn.',
  'already-open': 'Ca ngoại lệ này đã có yêu cầu giao lại đang mở hoặc đang chờ phát lại.',
  'version-conflict':
    'Phiên bản ca hoặc phiếu kiểm tra đã thay đổi. Hãy cập nhật phiên bản mới nhất.',
  'not-applicable': 'Ca ngoại lệ hoặc vận đơn hiện không đủ điều kiện để yêu cầu giao lại.',
  'case-closed': 'Ca ngoại lệ đã đóng (đã cứu, hoàn hàng hoặc chưa giải quyết).',
  'checklist-incomplete': 'Cần hoàn tất đủ cả 4 bước trong danh sách kiểm tra trước khi đóng.',
  'step-already-done': 'Bước này đã được ghi nhận hoàn tất với thông tin khác trước đó.',
  'version-exhausted': 'Phiên bản ca đã đạt giới hạn hệ thống; vui lòng liên hệ hỗ trợ kỹ thuật.',
  conflict: 'Yêu cầu bị xung đột trạng thái hoặc khoá chống trùng. Hãy kiểm tra lại.',
  validation: 'Thông tin gửi đi chưa hợp lệ. Hãy kiểm tra phiên bản, xác nhận và mã tham chiếu.',
  unavailable: 'Chưa xử lý được yêu cầu giao lại lúc này. Bạn có thể thử gửi lại.',
};

export class RedeliveryApiError extends Error {
  constructor(
    readonly kind: RedeliveryFailureKind,
    readonly correlationId: string | null,
    readonly currentVersion: number | null = null
  ) {
    super(FAILURE_MESSAGES[kind]);
    this.name = 'RedeliveryApiError';
  }
}

function mapRedeliveryError(
  status: number,
  body: unknown,
  token: string,
  header: string | null
): RedeliveryApiError {
  const correlationId = metaId(body) || header || clientRequestId();
  const err = errorObj(body);
  const code = typeof err?.code === 'string' ? err.code : null;
  const currentVersion = err && isVnd(err.current_version, 1) ? err.current_version : null;

  let kind: RedeliveryFailureKind = 'unavailable';
  if (status === 401) {
    kind = storedSessionToken() === token ? 'session' : 'stale-session';
  } else if (status === 403) {
    kind = 'forbidden';
  } else if (status === 404) {
    kind = 'not-found';
  } else if (status === 400) {
    kind = 'validation';
  } else if (status === 409) {
    if (code === 'REDELIVERY_ALREADY_OPEN') kind = 'already-open';
    else if (code === 'VERSION_CONFLICT') kind = 'version-conflict';
    else if (code === 'REDELIVERY_NOT_APPLICABLE' || code === 'CHECKLIST_NOT_APPLICABLE') {
      kind = 'not-applicable';
    } else if (code === 'CASE_CLOSED') kind = 'case-closed';
    else if (code === 'CHECKLIST_INCOMPLETE') kind = 'checklist-incomplete';
    else if (code === 'STEP_ALREADY_DONE') kind = 'step-already-done';
    else if (code === 'CASE_VERSION_EXHAUSTED') kind = 'version-exhausted';
    else kind = 'conflict';
  }
  return new RedeliveryApiError(kind, correlationId, currentVersion);
}

export async function requestExceptionRedelivery(
  token: string,
  caseId: string,
  input: ExceptionRedeliveryInput,
  idempotencyKey: string,
  signal: AbortSignal
): Promise<{ redelivery: ExceptionRedelivery; correlationId: string }> {
  const path = `/api/v1/exceptions/${encodeURIComponent(caseId)}/redelivery`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(input),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RedeliveryApiError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  const body: unknown = await response.json().catch(() => null);
  if (response.status !== 201 && response.status !== 200) {
    throw mapRedeliveryError(response.status, body, token, header);
  }
  const decoded = decodeExceptionRedelivery(body);
  if (!decoded) {
    throw new RedeliveryApiError('unavailable', metaId(body) || header || clientRequestId());
  }
  return decoded;
}

export async function tickRedeliveryStep(
  token: string,
  caseId: string,
  requestId: string,
  input: ExceptionRedeliveryStepInput,
  signal: AbortSignal
): Promise<{ redelivery: ExceptionRedelivery; correlationId: string }> {
  const path = `/api/v1/exceptions/${encodeURIComponent(caseId)}/redelivery/${encodeURIComponent(requestId)}/checklist`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RedeliveryApiError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  const body: unknown = await response.json().catch(() => null);
  if (response.status !== 200) {
    throw mapRedeliveryError(response.status, body, token, header);
  }
  const decoded = decodeExceptionRedelivery(body);
  if (!decoded) {
    throw new RedeliveryApiError('unavailable', metaId(body) || header || clientRequestId());
  }
  return decoded;
}

export async function closeRedeliveryChecklist(
  token: string,
  caseId: string,
  requestId: string,
  input: ExceptionRedeliveryCloseInput,
  signal: AbortSignal
): Promise<{ redelivery: ExceptionRedelivery; correlationId: string }> {
  const path = `/api/v1/exceptions/${encodeURIComponent(caseId)}/redelivery/${encodeURIComponent(requestId)}/close`;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RedeliveryApiError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  const body: unknown = await response.json().catch(() => null);
  if (response.status !== 200) {
    throw mapRedeliveryError(response.status, body, token, header);
  }
  const decoded = decodeExceptionRedelivery(body);
  if (!decoded) {
    throw new RedeliveryApiError('unavailable', metaId(body) || header || clientRequestId());
  }
  return decoded;
}
