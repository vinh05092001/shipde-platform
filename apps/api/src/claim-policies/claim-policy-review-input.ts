import { CanonicalApiException } from '../auth/auth.service';

const REASON_MAX_CODE_POINTS = 500;

export interface EffectiveRange {
  effective_from: Date | string;
  effective_to: Date | string | null;
}

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu duyệt chính sách khiếu nại không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

/** Closed empty body for submit/approve: allows missing body or `{}` and rejects any own key. */
export function emptyReviewInput(body: unknown): void {
  if (body === undefined) return;
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (Object.hasOwn(record, key)) invalid(key, 'UNKNOWN_FIELD');
  }
}

/**
 * Closed reject body: `{ reason }` only. `reason` is type-checked before any regex, NFC-normalized,
 * rejected if blank or containing Unicode control characters, bounded to 1–500 code points, and
 * returned untrimmed in NFC form.
 */
export function rejectInput(body: unknown): { reason: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (Object.hasOwn(record, key) && key !== 'reason') {
      invalid(key, 'UNKNOWN_FIELD');
    }
  }
  if (!Object.hasOwn(record, 'reason')) invalid('reason', 'REQUIRED');
  const raw = record.reason;
  if (typeof raw !== 'string') invalid('reason');
  const normalized = raw.normalize('NFC');
  if (/\p{Cc}/u.test(normalized)) invalid('reason');
  if (normalized.trim().length === 0) invalid('reason');
  const length = [...normalized].length;
  if (length < 1 || length > REASON_MAX_CODE_POINTS) invalid('reason');
  return { reason: normalized };
}

function isoDay(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
}

/**
 * Inclusive effective-range overlap predicate for `[effective_from, effective_to]`.
 * A `null` `effective_to` represents an open-ended range (+infinity).
 */
export function effectiveRangesOverlap(a: EffectiveRange, b: EffectiveRange): boolean {
  const aFrom = isoDay(a.effective_from);
  const aTo = a.effective_to === null ? null : isoDay(a.effective_to);
  const bFrom = isoDay(b.effective_from);
  const bTo = b.effective_to === null ? null : isoDay(b.effective_to);
  return (bTo === null || aFrom <= bTo) && (aTo === null || bFrom <= aTo);
}
