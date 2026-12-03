import { CanonicalApiException } from '../auth/auth.service';

const REASON_MAX_CODE_POINTS = 500;

/** Field names only: submitted values and client-chosen key names never enter an error body. */
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu duyệt biểu giá không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function record(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  return body as Record<string, unknown>;
}

/** Submit and approve take no input: no body or `{}`; any key is reported on `body` (D6). */
export function emptyReviewInput(body: unknown): void {
  if (body === undefined) return;
  if (Object.keys(record(body)).length > 0) invalid('body', 'UNKNOWN_FIELD');
}

/**
 * Reject takes `{ reason }` only (D6). The reason is type-checked before any regex, normalised
 * to NFC (never trimmed), and must be 1–500 code points, not blank and free of control characters.
 */
export function rejectReviewInput(body: unknown): { reason: string } {
  const input = record(body);
  if (Object.keys(input).some((key) => key !== 'reason')) invalid('body', 'UNKNOWN_FIELD');
  if (!Object.hasOwn(input, 'reason')) invalid('reason', 'REQUIRED');
  if (typeof input.reason !== 'string') invalid('reason');
  const reason = input.reason.normalize('NFC');
  const length = [...reason].length;
  if (/\p{Cc}/u.test(reason) || reason.trim().length === 0 || length > REASON_MAX_CODE_POINTS)
    invalid('reason');
  return { reason };
}
