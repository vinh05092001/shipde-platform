import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from './settlement-policy-input';

/** D12: the stored review note is at most 500 code points after NFC. */
export const REASON_MAX_CODE_POINTS = 500;

// Field names only: submitted values never enter an error body. An unknown key is reported as
// `body`, since a property name can itself carry PII (an e-mail address as a key).
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu duyệt chính sách đối soát không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function closedObject(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) invalid('body', 'UNKNOWN_FIELD');
  }
  return record;
}

/** Submit and approve take no body or exactly `{}` (D12). */
export function emptyReviewInput(body: unknown): void {
  if (body !== undefined) closedObject(body, []);
}

/**
 * Reject takes `{ reason }` only. The reason is type-checked before any regex, normalized to NFC,
 * free of control characters, not blank and 1-500 code points; it is stored untrimmed (D12).
 */
export function rejectInput(body: unknown): { reason: string } {
  const record = closedObject(body, ['reason']);
  if (!Object.hasOwn(record, 'reason')) invalid('reason', 'REQUIRED');
  const raw = record.reason;
  if (typeof raw !== 'string') invalid('reason');
  const reason = raw.normalize('NFC');
  if (/\p{Cc}/u.test(reason) || reason.trim().length === 0) invalid('reason');
  if ([...reason].length > REASON_MAX_CODE_POINTS) invalid('reason');
  return { reason };
}

/**
 * The correlation id an audit row may keep: a UUID (the form the server generates), else `null`,
 * so a client-chosen X-Correlation-Id such as a phone number never reaches the audit trail.
 */
export function auditCorrelationId(correlationId: string): string | null {
  return isUuid(correlationId) ? correlationId : null;
}
