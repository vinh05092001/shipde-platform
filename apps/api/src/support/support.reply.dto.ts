import { createHash } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';

function invalid(field: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Nội dung trao đổi không hợp lệ',
    false,
    undefined,
    [{ field, code: 'INVALID', message: 'Giá trị không hợp lệ' }]
  );
}

/**
 * A2 accepts only `message` (1–5000 code points, not blank). attachment_ids arrive with the
 * attachment slice; until then the field is rejected rather than silently ignored.
 */
export function replyInput(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('body');
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== 'message') return invalid('message');
  const value = (raw as { message: unknown }).message;
  if (typeof value !== 'string') return invalid('message');
  const message = value.normalize('NFC');
  const length = [...message].length;
  if (length < 1 || length > 5000 || !message.trim()) return invalid('message');
  // Hash the normalised text untrimmed: whitespace the shop typed is part of the reply.
  const request_hash = createHash('sha256').update(JSON.stringify({ message })).digest('hex');
  return { message, request_hash };
}

/** Idempotency-Key: 16–128 visible ASCII characters, so one character is one code point. */
export function replyKey(key: unknown): string {
  if (typeof key !== 'string' || !/^[\x21-\x7e]{16,128}$/.test(key))
    return invalid('Idempotency-Key');
  return key;
}

/** Thread paging: only limit and offset are accepted; anything else is a 400, never ignored. */
export function replyPage(query: Record<string, unknown>) {
  const allowed = new Map([
    ['limit', { fallback: 50, min: 1, max: 100 }],
    ['offset', { fallback: 0, min: 0, max: 100000 }],
  ]);
  for (const key of Object.keys(query)) if (!allowed.has(key)) invalid(key);
  const read = (key: 'limit' | 'offset') => {
    const rule = allowed.get(key)!;
    const value = query[key];
    if (value === undefined) return rule.fallback;
    if (typeof value !== 'string' || !/^\d{1,6}$/.test(value)) return invalid(key);
    const n = Number(value);
    return n >= rule.min && n <= rule.max ? n : invalid(key);
  };
  return { limit: read('limit'), offset: read('offset') };
}
