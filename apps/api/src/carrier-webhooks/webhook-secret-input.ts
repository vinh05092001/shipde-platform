import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';
import type { WebhookSecretBodyError } from './webhook-secret-body-parser';

/** Default bounded overlap when rotating a webhook secret: 1 hour (D10). */
export const DEFAULT_OVERLAP_SECONDS = 3600;
/** Hard upper bound on previous-key overlap: 24 hours (D10). */
export const MAX_OVERLAP_SECONDS = 86400;

function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu bí mật webhook không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

export function assertBodyParsed(error?: WebhookSecretBodyError): void {
  if (!error) return;
  if (error === 'UNSUPPORTED_ENCODING') invalid('content-encoding', 'UNSUPPORTED_ENCODING');
  if (error === 'INVALID_MEDIA_TYPE') invalid('content-type', 'INVALID_MEDIA_TYPE');
  if (error === 'BODY_NOT_ALLOWED') invalid('body', 'BODY_NOT_ALLOWED');
  invalid('body', 'INVALID_JSON');
}

export function parseAccountId(raw: unknown): string {
  if (typeof raw !== 'string' || !uuid.test(raw)) invalid('id');
  return raw.toLowerCase();
}

export function parseIdempotencyKey(raw: unknown): string {
  if (raw === undefined) invalid('Idempotency-Key', 'REQUIRED');
  if (
    typeof raw !== 'string' ||
    raw.length < 16 ||
    raw.length > 128 ||
    !/^[\x21-\x7e]+$/.test(raw)
  ) {
    invalid('Idempotency-Key');
  }
  return raw;
}

export function parseOverlapSeconds(body: unknown): number {
  if (body === undefined) return DEFAULT_OVERLAP_SECONDS;
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some((key) => key !== 'overlap_seconds')) invalid('body');
  if (!Object.hasOwn(record, 'overlap_seconds') || record.overlap_seconds === undefined) {
    return DEFAULT_OVERLAP_SECONDS;
  }
  const value = record.overlap_seconds;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_OVERLAP_SECONDS
  ) {
    invalid('overlap_seconds');
  }
  return value;
}

export function parseRevealInput(id: unknown, bodyError?: WebhookSecretBodyError): string {
  assertBodyParsed(bodyError);
  return parseAccountId(id);
}

export function parseRotateInput(
  id: unknown,
  body: unknown,
  key: unknown,
  bodyError?: WebhookSecretBodyError
): { accountId: string; key: string; overlap_seconds: number } {
  assertBodyParsed(bodyError);
  const accountId = parseAccountId(id);
  const validKey = parseIdempotencyKey(key);
  const overlap_seconds = parseOverlapSeconds(body);
  return { accountId, key: validKey, overlap_seconds };
}
