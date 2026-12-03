import { createHash } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from './period-input';

/** D4: why a closed period is reopened; a closed list, so the audit row never holds free text. */
export const REOPEN_REASONS = [
  'LATE_CARRIER_DATA',
  'BANK_CORRECTION',
  'AUDIT_CORRECTION',
  'OTHER',
] as const;
export type ReopenReason = (typeof REOPEN_REASONS)[number];
export type PeriodAction = 'CLOSE' | 'REOPEN';
/** D4: the note explaining a reopen, counted in code points. */
export const NOTE_MAX = 500;

export type TransitionCommand = {
  action: PeriodAction;
  periodId: string;
  key: string;
  reason_code: ReopenReason | null;
  note: string | null;
  /** sha256 of the normalized command; a reused key with another hash is IDEMPOTENCY_CONFLICT. */
  hash: string;
};

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu đóng hoặc mở lại kỳ không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

/** An id that is not a UUID names no period: the same 404 as an unknown or foreign one. */
export function periodNotFound(): CanonicalApiException {
  return new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy kỳ đối soát', false);
}

/** D5: 16–128 printable ASCII characters, the shared Idempotency-Key convention. */
export function idempotencyKey(raw: unknown): string {
  if (raw === undefined) invalid('Idempotency-Key', 'REQUIRED');
  if (typeof raw !== 'string' || !/^[\x21-\x7e]{16,128}$/.test(raw)) invalid('Idempotency-Key');
  return raw;
}

function record(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  const b = body as Record<string, unknown>;
  // `!== undefined`: an empty property name ("") is falsy but still an unknown key.
  const unknownKey = Object.keys(b).find((key) => !allowed.includes(key));
  if (unknownKey !== undefined) invalid(unknownKey, 'UNKNOWN_FIELD');
  return b;
}

/** NFC, at most NOTE_MAX code points, no control characters and not blank. Not trimmed. */
function note(raw: unknown): string {
  if (typeof raw !== 'string') invalid('note', raw === undefined ? 'REQUIRED' : 'INVALID_VALUE');
  const text = raw.normalize('NFC');
  if (!text.trim()) invalid('note', 'REQUIRED');
  if ([...text].length > NOTE_MAX || /\p{Cc}/u.test(text)) invalid('note');
  return text;
}

function command(
  action: PeriodAction,
  rawId: unknown,
  key: string,
  reason_code: ReopenReason | null,
  text: string | null
): TransitionCommand {
  if (!isUuid(rawId)) throw periodNotFound();
  const periodId = rawId.toLowerCase();
  const hash = createHash('sha256')
    .update(JSON.stringify([action, periodId, reason_code, text]))
    .digest('hex');
  return { action, periodId, key, reason_code, note: text, hash };
}

/** Close takes no fields: an absent body or `{}`. */
export function closeCommand(rawId: unknown, rawKey: unknown, body: unknown): TransitionCommand {
  if (!isUuid(rawId)) throw periodNotFound();
  const key = idempotencyKey(rawKey);
  if (body !== undefined) record(body, []);
  return command('CLOSE', rawId, key, null, null);
}

/** Reopen needs a listed reason code and a note (RBAC matrix: "Finance approver plus reason"). */
export function reopenCommand(rawId: unknown, rawKey: unknown, body: unknown): TransitionCommand {
  if (!isUuid(rawId)) throw periodNotFound();
  const key = idempotencyKey(rawKey);
  const b = record(body, ['reason_code', 'note']);
  const reason = REOPEN_REASONS.find((code) => code === b.reason_code);
  if (reason === undefined)
    invalid('reason_code', b.reason_code === undefined ? 'REQUIRED' : 'INVALID_VALUE');
  return command('REOPEN', rawId, key, reason, note(b.note));
}
