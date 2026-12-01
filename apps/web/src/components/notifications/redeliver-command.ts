import type {
  NotificationDeliveryRecoveryItemDto,
  RedeliverNotificationDeliveryRequest,
} from '@shipde/contracts';
import type { NotificationApiError } from './notifications-api';

export type Resolution = RedeliverNotificationDeliveryRequest['resolution'];

/**
 * One recovery decision. The body, including its idempotency key, is fixed when the operator submits it.
 * Every retry sends exactly this body, so a command whose answer was lost cannot take effect twice (D5).
 */
export interface RedeliverCommand {
  readonly item: NotificationDeliveryRecoveryItemDto;
  readonly body: Readonly<RedeliverNotificationDeliveryRequest>;
}

/** `randomUUID` only exists on HTTPS and localhost; `getRandomValues` works on every origin. */
function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A row without a submission ID cannot meet the API precondition, so it gets no command. */
export function createRedeliverCommand(
  item: NotificationDeliveryRecoveryItemDto,
  resolution: Resolution,
  providerMessageId: string
): RedeliverCommand | null {
  if (!item.provider_submission_id) return null;
  return Object.freeze({
    item,
    body: Object.freeze({
      expected_attempt: item.attempts,
      expected_provider_submission_id: item.provider_submission_id,
      idempotency_key: newIdempotencyKey(),
      resolution,
      provider_message_id: (resolution === 'MARK_SENT' && providerMessageId.trim()) || null,
    }),
  });
}

/**
 * Whether the command may have been committed after this failure. A lost answer or a 5xx proves nothing.
 * A later 401 or 403 does not settle an earlier uncertain send, because access is checked first.
 */
export function isUncertainAfter(
  error: Pick<NotificationApiError, 'kind'>,
  wasUncertain: boolean
): boolean {
  if (error.kind === 'unavailable') return true;
  return wasUncertain && (error.kind === 'unauthenticated' || error.kind === 'forbidden');
}
