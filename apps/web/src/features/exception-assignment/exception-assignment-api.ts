import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ExceptionAssignment, ExceptionAssignmentInput } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const exceptionAssignmentPath = (caseId: string) =>
  `/api/v1/exceptions/${encodeURIComponent(caseId)}/assignment`;

export const MAX_CASE_VERSION = 2147483647;

export type ExceptionAssignmentStatus = ExceptionAssignment['status'];

const STATUS_SET = new Set<string>([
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
]);

export type ExceptionAssignFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'scope-forbidden'
  | 'not-found'
  | 'version-conflict'
  | 'case-closed'
  | 'assignee-not-eligible'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class ExceptionAssignError extends Error {
  readonly kind: ExceptionAssignFailureKind;
  readonly correlationId: string | null;
  readonly currentVersion: number | null;

  constructor(
    kind: ExceptionAssignFailureKind,
    correlationId: string | null,
    currentVersion: number | null = null
  ) {
    super(exceptionAssignErrorMessage(kind, currentVersion));
    this.name = 'ExceptionAssignError';
    this.kind = kind;
    this.correlationId = correlationId;
    this.currentVersion = currentVersion;
  }
}

export function exceptionAssignErrorMessage(
  kind: ExceptionAssignFailureKind,
  currentVersion: number | null = null
): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền phân công hoặc nhận xử lý sự cố giao hàng.';
    case 'scope-forbidden':
      return 'Hồ sơ sự cố nằm ngoài phạm vi chi nhánh/kho ghi được cấp quyền của bạn.';
    case 'not-found':
      return 'Không tìm thấy hồ sơ sự cố trong phạm vi cửa hàng của bạn.';
    case 'version-conflict':
      return currentVersion !== null
        ? `Hồ sơ sự cố vừa được người khác cập nhật lên phiên bản v${currentVersion}. Hãy đồng bộ phiên bản mới trước khi gửi lại.`
        : 'Hồ sơ sự cố vừa bị cập nhật đồng thời. Hãy tải lại phiên bản mới nhất trước khi gửi lại.';
    case 'case-closed':
      return 'Hồ sơ sự cố đã kết thúc (đã cứu thành công, đã hoàn hoặc không xử lý được) nên không thể phân công lại.';
    case 'assignee-not-eligible':
      return 'Người được phân công không hợp lệ (không hoạt động, khác cửa hàng, thiếu quyền theo dõi sự cố hoặc ngoài phạm vi kho/chi nhánh).';
    case 'validation':
      return 'Mã người phụ trách (UUID) hoặc số phiên bản hồ sơ không hợp lệ.';
    case 'unavailable':
      return 'Máy chủ tạm thời bận. Vui lòng thử lại sau.';
    case 'invalid':
      return 'Phản hồi phân công sự cố từ máy chủ không đúng định dạng.';
  }
}

const ASSIGNMENT_KEYS = ['id', 'status', 'assigned_to', 'version', 'updated_at'];

const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP_RE.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

export function parseCaseVersion(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,10}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_CASE_VERSION) return null;
  return n;
}

export function decodeExceptionAssignment(raw: unknown): ExceptionAssignment | null {
  if (!isObject(raw) || !closed(raw, ASSIGNMENT_KEYS)) return null;
  if (!isUuid(raw.id)) return null;
  if (typeof raw.status !== 'string' || !STATUS_SET.has(raw.status)) return null;
  const assignedTo =
    raw.assigned_to === null
      ? null
      : isUuid(raw.assigned_to)
        ? (raw.assigned_to as string)
        : undefined;
  if (assignedTo === undefined) return null;
  if (
    typeof raw.version !== 'number' ||
    !Number.isSafeInteger(raw.version) ||
    raw.version < 1 ||
    raw.version > MAX_CASE_VERSION
  ) {
    return null;
  }
  if (!isTimestamp(raw.updated_at)) return null;

  return {
    id: raw.id as string,
    status: raw.status as ExceptionAssignmentStatus,
    assigned_to: assignedTo,
    version: raw.version,
    updated_at: raw.updated_at,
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

const readCurrentVersion = (body: unknown): number | null => {
  if (!isObject(body) || !isObject(body.error)) return null;
  const cv = body.error.current_version;
  return typeof cv === 'number' && Number.isSafeInteger(cv) && cv >= 1 && cv <= MAX_CASE_VERSION
    ? cv
    : null;
};

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function assignExceptionCase(
  token: string,
  caseId: string,
  input: ExceptionAssignmentInput,
  signal: AbortSignal
): Promise<{ assignment: ExceptionAssignment; correlationId: string | null }> {
  if (storedSessionToken() !== token) {
    throw new ExceptionAssignError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${exceptionAssignmentPath(caseId)}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Correlation-Id': reqId,
      },
      body: JSON.stringify({
        assignee_user_id: input.assignee_user_id,
        version: input.version,
      }),
    });
  } catch {
    throw new ExceptionAssignError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new ExceptionAssignError('session', correlationId);
  if (response.status === 403) {
    if (readErrorCode(body) === 'SCOPE_FORBIDDEN') {
      throw new ExceptionAssignError('scope-forbidden', correlationId);
    }
    throw new ExceptionAssignError('forbidden', correlationId);
  }
  if (response.status === 404) throw new ExceptionAssignError('not-found', correlationId);
  if (response.status === 409) {
    const code = readErrorCode(body);
    if (code === 'VERSION_CONFLICT') {
      throw new ExceptionAssignError('version-conflict', correlationId, readCurrentVersion(body));
    }
    throw new ExceptionAssignError('case-closed', correlationId);
  }
  if (response.status === 400 || response.status === 413) {
    if (readErrorCode(body) === 'ASSIGNEE_NOT_ELIGIBLE') {
      throw new ExceptionAssignError('assignee-not-eligible', correlationId);
    }
    throw new ExceptionAssignError('validation', correlationId);
  }
  if (response.status !== 200) throw new ExceptionAssignError('unavailable', correlationId);

  const assignment = isObject(body) ? decodeExceptionAssignment(body.data) : null;
  if (!assignment) throw new ExceptionAssignError('invalid', correlationId);

  return { assignment, correlationId };
}
