import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';

// Field names only: a submitted credential never enters an error body or a log line.
function invalid(fields: string[], code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu thông tin xác thực không hợp lệ',
    false,
    undefined,
    fields.map((field) => ({ field, code, message: 'Kiểm tra trường này' }))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function accountId(id: unknown): string {
  if (typeof id !== 'string' || !uuid.test(id)) invalid(['id']);
  return id.toLowerCase();
}

/** RFC 3339 date-time with an explicit offset; the stored instant is what the sweep compares. */
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
/** D11: a declared lifetime may reach at most ten years ahead. */
export const MAX_EXPIRY_MS = 10 * 366 * 24 * 60 * 60 * 1000;

/** D11: optional declared expiry; shape here, the future check runs after the replay lookup. */
function expiresAt(body: Record<string, unknown>): Date | null {
  if (!('expires_at' in body)) return null;
  const value = body.expires_at;
  const parts = typeof value === 'string' ? DATE_TIME.exec(value) : null;
  // Calendar check: the engine would roll 2027-02-30 over to March instead of refusing it.
  const [y, mo, d, h, mi, se] = (parts ?? []).slice(1, 7).map(Number);
  const day = new Date(Date.UTC(y, mo - 1, d));
  const real =
    day.getUTCMonth() === mo - 1 && day.getUTCDate() === d && h < 24 && mi < 60 && se < 60;
  if (!parts || !real) invalid(['expires_at']);
  return new Date(value as string);
}

/** D11: the declared expiry must still lie ahead, within the bound, when a rotation is accepted. */
export function assertFutureExpiry(at: Date | null, now: Date) {
  const ms = at ? at.getTime() - now.getTime() : 1;
  if (ms <= 0 || ms > MAX_EXPIRY_MS) invalid(['expires_at']);
}

/** D5: rotation is a replayable command; the key is scoped to tenant and operation. */
export function rotateInput(id: unknown, body: unknown, key: unknown) {
  const missing = key === undefined ? ['Idempotency-Key'] : [];
  if (isRecord(body) && !('credential' in body)) missing.push('credential');
  if (missing.length) invalid(missing, 'REQUIRED');
  const account = accountId(id);
  if (typeof key !== 'string' || key.length < 16 || key.length > 128 || !/^[\x21-\x7e]+$/.test(key))
    invalid(['Idempotency-Key']);
  const known = new Set(['credential', 'expires_at']);
  if (!isRecord(body) || Object.keys(body).some((name) => !known.has(name))) invalid(['body']);
  const credential = body.credential;
  if (!isRecord(credential) || Object.keys(credential).some((name) => name !== 'token'))
    invalid(['credential']);
  const token = credential.token;
  if (typeof token !== 'string' || !token.trim() || token.length > 4096)
    invalid(['credential.token']);
  return { account, key, token, expires_at: expiresAt(body) };
}
