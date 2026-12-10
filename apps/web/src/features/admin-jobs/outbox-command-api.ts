import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { isDateTime } from './outbox-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export type OutboxCommandAction = 'requeue' | 'discard';
export type OutboxCommandData = components['schemas']['OutboxEventCommandResponse']['data'];

export interface OutboxCommandResult {
  action: OutboxCommandAction;
  data: OutboxCommandData;
  correlationId: string;
}

export type OutboxCommandFailureKind =
  | 'session'
  | 'forbidden'
  | 'not_found'
  | 'stale'
  | 'not_requeueable'
  | 'unavailable';

export const COMMAND_ERROR_TEXT: Record<OutboxCommandFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực. Vui lòng đăng nhập lại.',
  forbidden: 'Chỉ quản trị viên Ship Dễ đang hoạt động mới được thao tác trên hàng đợi xử lý nền.',
  not_found: 'Không tìm thấy sự kiện trong hàng đợi (có thể đã bị xóa hoặc mã không hợp lệ).',
  stale: 'Sự kiện đã thay đổi trạng thái hoặc phiên bản. Hãy tải lại danh sách rồi thử lại.',
  not_requeueable:
    'Loại sự kiện này không hỗ trợ đưa lại hàng đợi (sự kiện thông báo được xử lý ở màn hình khôi phục thông báo).',
  unavailable: 'Chưa thể thực hiện thao tác lúc này. Không có thay đổi nào được xác nhận.',
};

export class OutboxCommandError extends Error {
  constructor(
    readonly kind: OutboxCommandFailureKind,
    readonly correlationId: string | null = null
  ) {
    super(COMMAND_ERROR_TEXT[kind]);
    this.name = 'OutboxCommandError';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isCorrelation = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 128 && /^[\x21-\x7e]+$/.test(v);

const DATA_KEYS = ['id', 'status', 'attempts', 'version', 'scheduled_at'] as const;

/** Strict decoder for OutboxEventCommandResponse; returns null on any off-contract shape. */
export function decodeOutboxCommandResponse(
  body: unknown,
  action: OutboxCommandAction,
  expectedEventId: string,
  expectedVersion: number
): OutboxCommandResult | null {
  if (!isRecord(body) || !hasKeys(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isRecord(meta) || !hasKeys(meta, ['correlation_id']) || !isCorrelation(meta.correlation_id))
    return null;
  if (!isRecord(data) || !hasKeys(data, DATA_KEYS)) return null;
  if (typeof data.id !== 'string' || !UUID.test(data.id) || data.id !== expectedEventId)
    return null;
  const expectedStatus = action === 'requeue' ? 'PENDING' : 'DISCARDED';
  if (data.status !== expectedStatus) return null;
  if (!isCount(data.attempts) || !isCount(data.version) || data.version <= expectedVersion)
    return null;
  if (action === 'requeue' && data.attempts !== 0) return null;
  if (!isDateTime(data.scheduled_at)) return null;

  return {
    action,
    data: {
      id: data.id,
      status: expectedStatus,
      attempts: data.attempts,
      version: data.version,
      scheduled_at: data.scheduled_at,
    },
    correlationId: meta.correlation_id,
  };
}

/** Maps HTTP status and canonical error code to a closed failure kind (no server messages). */
export function outboxCommandFailureOf(status: number, body: unknown): OutboxCommandFailureKind {
  if (status === 401) return 'session';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) {
    const code = isRecord(body) && isRecord(body.error) ? body.error.code : undefined;
    if (code === 'OUTBOX_EVENT_NOT_REQUEUEABLE') return 'not_requeueable';
    return 'stale';
  }
  return 'unavailable';
}

function extractCorrelation(body: unknown, res: Response | null): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (isCorrelation(meta)) return meta;
  const header = res?.headers.get('x-correlation-id') ?? null;
  return isCorrelation(header) ? header : null;
}

/**
 * POST /api/v1/admin/jobs/outbox-events/{id}/{requeue|discard} with { expected_version }.
 * B2/B3: authenticates strictly with the caller's session token, and decides 401/403 on the
 * status line without reading the body (keeping x-correlation-id from headers).
 */
export async function runOutboxCommand(
  token: string,
  eventId: string,
  expectedVersion: number,
  action: OutboxCommandAction,
  signal: AbortSignal
): Promise<OutboxCommandResult> {
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/admin/jobs/outbox-events/${encodeURIComponent(eventId)}/${action}`,
      {
        method: 'POST',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ expected_version: expectedVersion }),
        signal,
      }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    throw new OutboxCommandError('unavailable', null);
  }

  const header = res.headers.get('x-correlation-id');
  const headerCorrelation = isCorrelation(header) ? header : null;
  if (res.status === 401 || res.status === 403) {
    void res.body?.cancel().catch(() => {});
    throw new OutboxCommandError(res.status === 401 ? 'session' : 'forbidden', headerCorrelation);
  }

  const body: unknown = await res.json().catch(() => null);
  const correlationId = extractCorrelation(body, res);
  if (res.status !== 200) {
    throw new OutboxCommandError(outboxCommandFailureOf(res.status, body), correlationId);
  }
  const decoded = decodeOutboxCommandResponse(body, action, eventId, expectedVersion);
  if (!decoded) {
    throw new OutboxCommandError('unavailable', correlationId);
  }
  return decoded;
}
