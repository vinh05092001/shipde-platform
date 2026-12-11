import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RetentionPolicy, RetentionPolicyInput } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const RETENTION_POLICIES_PATH = '/api/v1/privacy/retention-policies';

export type RetentionDataClass = RetentionPolicy['data_class'];

export const RETENTION_DATA_CLASSES: readonly RetentionDataClass[] = [
  'SOURCE_ORDER_PII',
  'IMPORT_RAW_FILES',
  'EXPORT_FILES',
  'EVIDENCE_MEDIA',
] as const;

export const MIN_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;

export type RetentionFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'conflict'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class RetentionPolicyError extends Error {
  readonly kind: RetentionFailureKind;
  readonly correlationId: string | null;

  constructor(kind: RetentionFailureKind, correlationId: string | null) {
    super(retentionErrorMessage(kind));
    this.name = 'RetentionPolicyError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function retentionErrorMessage(kind: RetentionFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền xem hoặc chỉnh sửa chính sách lưu giữ dữ liệu của cửa hàng.';
    case 'conflict':
      return 'Cấu hình lưu giữ vừa được cập nhật đồng thời. Vui lòng tải lại và thử lại.';
    case 'validation':
      return 'Số ngày lưu giữ không hợp lệ (chỉ chấp nhận số nguyên từ 30 đến 3650 ngày, hoặc tắt tự động xóa).';
    case 'unavailable':
      return 'Máy chủ tạm thời bận. Vui lòng thử lại sau.';
    case 'invalid':
      return 'Phản hồi chính sách lưu giữ dữ liệu từ máy chủ không đúng định dạng.';
  }
}

const DATA_CLASS_SET = new Set<string>(RETENTION_DATA_CLASSES);
const POLICY_KEYS = ['data_class', 'retention_days', 'updated_by', 'updated_at'];

const TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP_RE.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

/** Parse whole days (30..3650) or empty string -> null (turn automatic deletion off). */
export function parseRetentionDaysInput(
  raw: string
): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!/^\d{2,4}$/.test(trimmed)) return { ok: false };
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < MIN_RETENTION_DAYS || num > MAX_RETENTION_DAYS) {
    return { ok: false };
  }
  return { ok: true, value: num };
}

export function decodeRetentionPolicy(raw: unknown): RetentionPolicy | null {
  if (!isObject(raw) || !closed(raw, POLICY_KEYS)) return null;
  if (typeof raw.data_class !== 'string' || !DATA_CLASS_SET.has(raw.data_class)) return null;

  let retentionDays: number | null;
  if (raw.retention_days === null) {
    retentionDays = null;
  } else if (
    typeof raw.retention_days === 'number' &&
    Number.isSafeInteger(raw.retention_days) &&
    raw.retention_days >= MIN_RETENTION_DAYS &&
    raw.retention_days <= MAX_RETENTION_DAYS
  ) {
    retentionDays = raw.retention_days;
  } else {
    return null;
  }

  const updatedBy =
    raw.updated_by === null
      ? null
      : isUuid(raw.updated_by)
        ? (raw.updated_by as string)
        : undefined;
  const updatedAt =
    raw.updated_at === null ? null : isTimestamp(raw.updated_at) ? raw.updated_at : undefined;
  if (updatedBy === undefined || updatedAt === undefined) return null;
  if ((updatedBy === null) !== (updatedAt === null)) return null;

  return {
    data_class: raw.data_class as RetentionDataClass,
    retention_days: retentionDays,
    updated_by: updatedBy,
    updated_at: updatedAt,
  };
}

const readCorrelationId = (body: unknown): string | null =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function fetchRetentionPolicies(
  token: string,
  signal: AbortSignal
): Promise<{ policies: RetentionPolicy[]; correlationId: string | null }> {
  if (storedSessionToken() !== token) {
    throw new RetentionPolicyError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${RETENTION_POLICIES_PATH}`, {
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
    throw new RetentionPolicyError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new RetentionPolicyError('session', correlationId);
  if (response.status === 403) throw new RetentionPolicyError('forbidden', correlationId);
  if (response.status !== 200) throw new RetentionPolicyError('unavailable', correlationId);

  if (!isObject(body) || !Array.isArray(body.data)) {
    throw new RetentionPolicyError('invalid', correlationId);
  }
  const policies: RetentionPolicy[] = [];
  for (const item of body.data) {
    const decoded = decodeRetentionPolicy(item);
    if (!decoded) throw new RetentionPolicyError('invalid', correlationId);
    policies.push(decoded);
  }
  return { policies, correlationId };
}

export async function updateRetentionPolicy(
  token: string,
  input: RetentionPolicyInput,
  signal: AbortSignal
): Promise<{ policy: RetentionPolicy; correlationId: string | null }> {
  if (storedSessionToken() !== token) {
    throw new RetentionPolicyError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${RETENTION_POLICIES_PATH}`, {
      method: 'PUT',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Correlation-Id': reqId,
      },
      body: JSON.stringify({
        data_class: input.data_class,
        retention_days: input.retention_days,
      }),
    });
  } catch {
    throw new RetentionPolicyError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new RetentionPolicyError('session', correlationId);
  if (response.status === 403) throw new RetentionPolicyError('forbidden', correlationId);
  if (response.status === 409) throw new RetentionPolicyError('conflict', correlationId);
  if (response.status === 400 || response.status === 413 || response.status === 415) {
    throw new RetentionPolicyError('validation', correlationId);
  }
  if (response.status !== 200) throw new RetentionPolicyError('unavailable', correlationId);

  const policy = isObject(body) ? decodeRetentionPolicy(body.data) : null;
  if (!policy) throw new RetentionPolicyError('invalid', correlationId);

  return { policy, correlationId };
}
