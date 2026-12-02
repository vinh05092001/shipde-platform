/** The user an admin resets, as shown in the dialog. */
export interface MfaResetTarget {
  readonly id: string;
  readonly name: string;
}

/**
 * One reset request. Reason, idempotency key and request id are fixed when the admin submits.
 * A retry after a lost answer sends exactly this command, so the API replays the first result
 * instead of resetting twice or answering IDEMPOTENCY_CONFLICT (AC-AUTH-05-21).
 */
export interface MfaResetCommand {
  readonly target: MfaResetTarget;
  readonly reason: string;
  readonly idempotencyKey: string;
  /** Shown as the lookup code when the API never answered with its own correlation id. */
  readonly requestId: string;
}

export const REASON_MAX_CODE_POINTS = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export type ReasonProblem = 'empty' | 'too_long';

export function reasonProblem(raw: string): ReasonProblem | null {
  const reason = raw.normalize('NFC').trim();
  if (!reason) return 'empty';
  if (Array.from(reason).length > REASON_MAX_CODE_POINTS) return 'too_long';
  return null;
}

/** `randomUUID` only exists on HTTPS and localhost; `getRandomValues` works on every origin. */
function randomHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Returns null when the reason is not sendable or the target id cannot be a user id. */
export function createMfaResetCommand(
  target: MfaResetTarget,
  rawReason: string
): MfaResetCommand | null {
  if (!isUuid(target.id) || reasonProblem(rawReason)) return null;
  return Object.freeze({
    target: Object.freeze({ id: target.id, name: target.name }),
    reason: rawReason.normalize('NFC').trim(),
    idempotencyKey: randomHex(),
    requestId: `web-${randomHex()}`,
  });
}
