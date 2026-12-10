import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ReturnCustody, ReturnCustodyEvent } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  closed,
  CodLedgerApiError,
  clientRequestId,
  isObject,
  isUuid,
  isVnd,
  oneOf,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const CUSTODY_EVENT_TYPES = ['HANDOVER', 'ACCESS'] as const;
export const CUSTODY_PAGE_SIZES = [20, 50] as const;
export type CustodyPageSize = (typeof CUSTODY_PAGE_SIZES)[number];

export const EVENT_TYPE_LABELS: Record<ReturnCustodyEvent['event_type'], string> = {
  HANDOVER: 'Bàn giao kiện hoàn',
  ACCESS: 'Truy cập hồ sơ chuỗi',
};

const EVENT_KEYS = [
  'seq',
  'event_type',
  'actor_user_id',
  'from_user_id',
  'to_user_id',
  'occurred_at',
  'prev_hash',
  'event_hash',
];

const CUSTODY_KEYS = ['return_id', 'current_holder_user_id', 'page_chain_intact', 'events'];

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

export function isReturnCustodyEvent(v: unknown): v is ReturnCustodyEvent {
  if (
    !isObject(v) ||
    !closed(v, EVENT_KEYS) ||
    !isVnd(v.seq, 1) ||
    !oneOf(CUSTODY_EVENT_TYPES, v.event_type) ||
    !isUuid(v.actor_user_id) ||
    !isTimestamp(v.occurred_at) ||
    typeof v.event_hash !== 'string' ||
    v.event_hash.trim() === ''
  ) {
    return false;
  }
  if (
    v.seq === 1
      ? v.prev_hash !== null
      : typeof v.prev_hash !== 'string' || v.prev_hash.trim() === ''
  ) {
    return false;
  }
  if (v.event_type === 'ACCESS') {
    return v.from_user_id === null && v.to_user_id === null;
  }
  return (v.from_user_id === null || isUuid(v.from_user_id)) && isUuid(v.to_user_id);
}

export interface ReturnCustodyPage {
  custody: ReturnCustody;
  page: number;
  pageSize: number;
  asOfSeq: number;
  correlationId: string;
}

export function decodeReturnCustody(
  body: unknown,
  expectedPage: number,
  expectedPageSize: number
): ReturnCustodyPage | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  const meta = body.meta;
  if (
    !isObject(meta) ||
    !closed(meta, ['correlation_id', 'page', 'page_size', 'as_of_seq']) ||
    typeof meta.correlation_id !== 'string' ||
    meta.correlation_id.trim() === '' ||
    meta.page !== expectedPage ||
    meta.page_size !== expectedPageSize ||
    !isVnd(meta.as_of_seq, 1)
  ) {
    return null;
  }
  const data = body.data;
  if (
    !isObject(data) ||
    !closed(data, CUSTODY_KEYS) ||
    !isUuid(data.return_id) ||
    (data.current_holder_user_id !== null && !isUuid(data.current_holder_user_id)) ||
    typeof data.page_chain_intact !== 'boolean' ||
    !Array.isArray(data.events) ||
    data.events.length > expectedPageSize ||
    !data.events.every(isReturnCustodyEvent)
  ) {
    return null;
  }
  return {
    custody: data as unknown as ReturnCustody,
    page: meta.page,
    pageSize: meta.page_size,
    asOfSeq: meta.as_of_seq,
    correlationId: meta.correlation_id,
  };
}

export interface DecodedHandoverResult {
  event: ReturnCustodyEvent;
  replayed: boolean;
  correlationId: string;
}

export function decodeHandoverResponse(body: unknown): DecodedHandoverResult | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  const meta = body.meta;
  if (
    !isObject(meta) ||
    !closed(meta, ['correlation_id', 'replayed']) ||
    typeof meta.correlation_id !== 'string' ||
    meta.correlation_id.trim() === '' ||
    typeof meta.replayed !== 'boolean'
  ) {
    return null;
  }
  if (!isReturnCustodyEvent(body.data) || body.data.event_type !== 'HANDOVER') return null;
  return {
    event: body.data,
    replayed: meta.replayed,
    correlationId: meta.correlation_id,
  };
}

const metaId = (body: unknown) =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const errorCode = (body: unknown) =>
  isObject(body) && isObject(body.error) && typeof body.error.code === 'string'
    ? body.error.code
    : null;

export interface ReturnCustodyQuery {
  returnId: string;
  page: number;
  pageSize: CustodyPageSize;
  asOfSeq: number | null;
  attempt: number;
}

export type ReturnCustodyLoadResult =
  | { status: 'ok'; data: ReturnCustodyPage }
  | { status: 'not-found'; correlationId: string };

export async function loadReturnCustody(
  token: string,
  query: ReturnCustodyQuery,
  signal: AbortSignal
): Promise<ReturnCustodyLoadResult> {
  const params = new URLSearchParams({
    page: String(query.page),
    page_size: String(query.pageSize),
  });
  if (query.asOfSeq !== null) params.set('as_of_seq', String(query.asOfSeq));
  const path = `/api/v1/returns/${encodeURIComponent(query.returnId)}/custody?${params.toString()}`;

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CodLedgerApiError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  if (response.status === 404) {
    const body: unknown = await response.json().catch(() => null);
    return { status: 'not-found', correlationId: metaId(body) || header || clientRequestId() };
  }

  if (response.status !== 200) {
    let kind: 'session' | 'stale-session' | 'forbidden' | 'validation' | 'unavailable' =
      'unavailable';
    if (response.status === 401) {
      kind = storedSessionToken() === token ? 'session' : 'stale-session';
    } else if (response.status === 403) {
      kind = 'forbidden';
    } else if (response.status === 400) {
      kind = 'validation';
    }
    const fallback = header || clientRequestId();
    const details = response.json().then(metaId, () => null);
    throw new CodLedgerApiError(
      kind,
      fallback,
      details.then((id) => id ?? fallback)
    );
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = metaId(body) || header || clientRequestId();
  const decoded = decodeReturnCustody(body, query.page, query.pageSize);
  if (!decoded) throw new CodLedgerApiError('unavailable', correlationId);
  return { status: 'ok', data: decoded };
}

export type HandoverFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'same-holder'
  | 'conflict'
  | 'validation'
  | 'unavailable';

const HANDOVER_MESSAGES: Record<HandoverFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  'stale-session': 'Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.',
  forbidden: 'Vai trò hoặc phạm vi kho của bạn chưa được cấp quyền bàn giao kiện hoàn này.',
  'not-found': 'Không tìm thấy hồ sơ hàng hoàn trong phạm vi của bạn.',
  'same-holder': 'Người nhận bàn giao đang là người giữ kiện hoàn hiện tại.',
  conflict:
    'Yêu cầu bàn giao bị xung đột trạng thái hoặc khoá chống trùng. Hãy làm mới rồi thử lại.',
  validation: 'Người nhận không hợp lệ hoặc chưa đủ quyền nhận kiện hoàn tại kho này.',
  unavailable: 'Chưa ghi nhận được lượt bàn giao lúc này. Bạn có thể thử gửi lại.',
};

export class ReturnHandoverError extends Error {
  constructor(
    readonly kind: HandoverFailureKind,
    readonly correlationId: string | null,
    readonly details: Promise<string> = Promise.resolve(correlationId ?? clientRequestId())
  ) {
    super(HANDOVER_MESSAGES[kind]);
    this.name = 'ReturnHandoverError';
  }
}

export async function recordReturnHandover(
  token: string,
  returnId: string,
  toUserId: string,
  idempotencyKey: string,
  signal: AbortSignal
): Promise<DecodedHandoverResult> {
  const path = `/api/v1/returns/${encodeURIComponent(returnId)}/custody/handovers`;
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
      body: JSON.stringify({ to_user_id: toUserId.trim() }),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ReturnHandoverError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  if (response.status !== 201 && response.status !== 200) {
    const body: unknown = await response.json().catch(() => null);
    const correlationId = metaId(body) || header || clientRequestId();
    const code = errorCode(body);
    let kind: HandoverFailureKind = 'unavailable';
    if (response.status === 401) {
      kind = storedSessionToken() === token ? 'session' : 'stale-session';
    } else if (response.status === 403) {
      kind = 'forbidden';
    } else if (response.status === 404) {
      kind = 'not-found';
    } else if (response.status === 409) {
      kind = code === 'CUSTODY_SAME_HOLDER' ? 'same-holder' : 'conflict';
    } else if (response.status === 400) {
      kind = 'validation';
    }
    throw new ReturnHandoverError(kind, correlationId);
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = metaId(body) || header || clientRequestId();
  const decoded = decodeHandoverResponse(body);
  if (!decoded) throw new ReturnHandoverError('unavailable', correlationId);
  return decoded;
}
