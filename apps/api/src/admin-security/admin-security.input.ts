import { CanonicalApiException } from '../auth/auth.service';

/** FEAT-ADM-07 D2: every security operation names one of these reasons. */
export const SECURITY_REASONS = [
  'SHOP_REQUEST',
  'SECURITY_INCIDENT',
  'ACCOUNT_RECOVERY',
  'PLATFORM_REVIEW',
] as const;
export type SecurityReason = (typeof SECURITY_REASONS)[number];
export const NOTE_MAX_CODE_POINTS = 500;
const MAX_VERSION = 2147483647;
const NOTE_CONTROL = /[\u0000-\u001f\u007f]/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

export interface ChangeControl {
  expected_version: number;
  reason: SecurityReason;
  note: string | null;
}
export interface SettingsCommand extends ChangeControl {
  require_mfa_all_staff: boolean;
}
export interface RevokeCommand extends ChangeControl {
  user_id: string | null;
}

// Field names and codes only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu thao tác bảo mật không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function record(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body', 'INVALID_JSON');
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some((key) => !allowed.includes(key))) invalid('body', 'UNKNOWN_FIELD');
  return b;
}

function changeControl(b: Record<string, unknown>): ChangeControl {
  const version = b.expected_version;
  if (typeof version !== 'number' || !Number.isInteger(version)) invalid('expected_version');
  if (version < 0 || version > MAX_VERSION) invalid('expected_version', 'OUT_OF_RANGE');
  const reason = b.reason;
  if (typeof reason !== 'string' || !(SECURITY_REASONS as readonly string[]).includes(reason)) {
    invalid('reason');
  }
  let note: string | null = null;
  if (b.note !== undefined && b.note !== null) {
    if (typeof b.note !== 'string') invalid('note');
    // Control characters, tab and line breaks included, would let a note forge lines in an audit
    // export. Checked before trimming, so a leading or trailing one is refused, not stripped.
    if (NOTE_CONTROL.test(b.note)) invalid('note');
    const trimmed = b.note.trim();
    if ([...trimmed].length > NOTE_MAX_CODE_POINTS) invalid('note', 'TOO_LONG');
    note = trimmed.length > 0 ? trimmed : null;
  }
  return { expected_version: version, reason: reason as SecurityReason, note };
}

export function settingsCommand(body: unknown): SettingsCommand {
  const b = record(body, ['require_mfa_all_staff', 'expected_version', 'reason', 'note']);
  if (typeof b.require_mfa_all_staff !== 'boolean') invalid('require_mfa_all_staff');
  return { ...changeControl(b), require_mfa_all_staff: b.require_mfa_all_staff };
}

export function revokeCommand(body: unknown): RevokeCommand {
  const b = record(body, ['user_id', 'expected_version', 'reason', 'note']);
  if (b.user_id !== undefined && b.user_id !== null && !isUuid(b.user_id)) invalid('user_id');
  return { ...changeControl(b), user_id: (b.user_id as string | undefined) ?? null };
}

export function mfaResetCommand(body: unknown): ChangeControl {
  return changeControl(record(body, ['expected_version', 'reason', 'note']));
}
