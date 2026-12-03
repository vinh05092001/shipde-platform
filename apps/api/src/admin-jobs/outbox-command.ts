import { QUEUE_SMOKE_EVENT_TYPE } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

export type OutboxCommandKind = 'requeue' | 'discard';

/**
 * D8: event types whose worker may run again safely. Notification events are recovered on the
 * FEAT-COM-09 screen (a requeued email could be sent twice); a type joins this list only once its
 * worker is proven idempotent. Discard applies to every dead letter.
 */
export const REQUEUEABLE_EVENT_TYPES: readonly string[] = [QUEUE_SMOKE_EVENT_TYPE];

/** At most fifteen digits: far above any version, and inside the safe integer range of the API. */
const COMMAND =
  /^[ \t\r\n]*\{[ \t\r\n]*"expected_version"[ \t\r\n]*:[ \t\r\n]*(0|[1-9][0-9]{0,14})[ \t\r\n]*\}[ \t\r\n]*$/;

function invalid(field: string) {
  return new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Lệnh xử lý sự kiện không hợp lệ',
    false,
    undefined,
    [{ field, code: 'INVALID_VALUE', message: 'Kiểm tra trường này' }]
  );
}

/**
 * D7: the body is exactly `{"expected_version": <integer>}`, read from the raw text so a fraction,
 * an exponent, a duplicate key or any other key is rejected instead of being rounded or ignored by
 * JSON.parse. Only the field name is reported, never the submitted text.
 */
export function expectedVersion(text: string | null | undefined): bigint {
  const m = typeof text === 'string' ? COMMAND.exec(text) : null;
  if (!m) throw invalid('expected_version');
  return BigInt(m[1]);
}

export function notFound() {
  return new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy sự kiện hàng đợi');
}

/** A path id that is not a UUID can match no event: the canonical 404, after authorization. */
export function eventId(raw: unknown): string {
  if (!isUuid(raw)) throw notFound();
  return raw.toLowerCase();
}

/** The event is no longer the dead letter the operator saw (its status or version moved). */
export function staleEvent() {
  return new CanonicalApiException(
    409,
    'STALE_OUTBOX_EVENT',
    'Sự kiện đã thay đổi, hãy tải lại hàng đợi'
  );
}

export function notRequeueable() {
  return new CanonicalApiException(
    409,
    'OUTBOX_EVENT_NOT_REQUEUEABLE',
    'Loại sự kiện này không chạy lại được từ đây'
  );
}
