import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  NotificationDeliveryRecoveryItemDto,
  NotificationItemDto,
  RedeliverNotificationDeliveryRequest,
} from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export type ApiFailureKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation'
  /** No usable answer, so a command may or may not have been committed. */
  | 'unavailable';

const KIND_BY_STATUS: Record<number, ApiFailureKind> = {
  400: 'validation',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
};

/** The delivery's values when the API refused a stale command. Some 409 answers leave them out. */
export interface CurrentDelivery {
  state: string;
  attempts: number;
  submissionId: string | null;
}

export class NotificationApiError extends Error {
  constructor(
    readonly kind: ApiFailureKind,
    message: string,
    readonly correlationId: string | null = null,
    readonly current: CurrentDelivery | null = null
  ) {
    super(message);
    this.name = 'NotificationApiError';
  }
}

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface NotificationFilters {
  unreadOnly: boolean;
  severity: '' | NotificationItemDto['severity'];
  eventType: '' | NotificationItemDto['event_type'];
}

export interface RecipientProfile {
  timezone: string;
  email_usable: boolean;
}

export type RecoveryState = '' | 'UNKNOWN' | 'DEAD_LETTER';

export type RedeliverResult = Pick<
  NotificationDeliveryRecoveryItemDto,
  'id' | 'state' | 'attempts' | 'provider_submission_id'
>;

async function request<T>(
  token: string,
  path: string,
  init: { method?: 'POST'; body?: unknown; signal?: AbortSignal } = {}
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1${path}`, {
      method: init.method ?? 'GET',
      cache: 'no-store',
      signal: init.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new NotificationApiError('unavailable', 'Không kết nối được máy chủ.');
  }

  const correlationId = response.headers.get('x-correlation-id');
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const kind = KIND_BY_STATUS[response.status] ?? 'unavailable';
    const message = body?.error?.message;
    throw new NotificationApiError(
      kind,
      // Server errors can carry internal text, so only show messages for known request errors.
      kind !== 'unavailable' && typeof message === 'string'
        ? message
        : 'Máy chủ chưa xử lý được yêu cầu.',
      correlationId,
      typeof body?.error?.current_state === 'string'
        ? {
            state: body.error.current_state,
            attempts: body.error.current_attempts,
            submissionId: body.error.current_provider_submission_id,
          }
        : null
    );
  }
  if (!body?.data) {
    throw new NotificationApiError(
      'unavailable',
      'Máy chủ trả về dữ liệu không hợp lệ.',
      correlationId
    );
  }
  return body.data as T;
}

function query(params: Record<string, string | null | undefined>): string {
  const entries = Object.entries(params).filter((entry): entry is [string, string] => !!entry[1]);
  return entries.length ? `?${new URLSearchParams(entries)}` : '';
}

export function fetchNotifications(
  token: string,
  filters: NotificationFilters,
  cursor: string | null,
  signal?: AbortSignal
) {
  return request<Page<NotificationItemDto>>(
    token,
    `/notifications${query({
      unread_only: filters.unreadOnly ? 'true' : null,
      severity: filters.severity,
      event_type: filters.eventType,
      cursor,
    })}`,
    { signal }
  );
}

export async function fetchUnreadCount(token: string, signal?: AbortSignal): Promise<number> {
  const data = await request<{ unread_count: number }>(token, '/notifications/unread-count', {
    signal,
  });
  return data.unread_count;
}

export function fetchRecipientProfile(token: string, signal?: AbortSignal) {
  return request<RecipientProfile>(token, '/me', { signal });
}

export function markNotificationRead(token: string, id: string) {
  return request<Pick<NotificationItemDto, 'id' | 'status' | 'read_at'>>(
    token,
    `/notifications/${encodeURIComponent(id)}/read`,
    { method: 'POST' }
  );
}

export function markAllNotificationsRead(token: string) {
  return request<unknown>(token, '/notifications/read-all', { method: 'POST' });
}

export function fetchRecoverableDeliveries(
  token: string,
  state: RecoveryState,
  cursor: string | null,
  signal?: AbortSignal
) {
  return request<Page<NotificationDeliveryRecoveryItemDto>>(
    token,
    `/admin/notification-deliveries${query({ state, cursor })}`,
    { signal }
  );
}

export function redeliverNotification(
  token: string,
  deliveryId: string,
  body: RedeliverNotificationDeliveryRequest
) {
  return request<RedeliverResult>(
    token,
    `/admin/notification-deliveries/${encodeURIComponent(deliveryId)}/redeliver`,
    { method: 'POST', body }
  );
}
