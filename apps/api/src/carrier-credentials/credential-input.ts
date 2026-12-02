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

/** D5: rotation is a replayable command; the key is scoped to tenant and operation. */
export function rotateInput(id: unknown, body: unknown, key: unknown) {
  const missing = key === undefined ? ['Idempotency-Key'] : [];
  if (isRecord(body) && !('credential' in body)) missing.push('credential');
  if (missing.length) invalid(missing, 'REQUIRED');
  const account = accountId(id);
  if (typeof key !== 'string' || key.length < 16 || key.length > 128 || !/^[\x21-\x7e]+$/.test(key))
    invalid(['Idempotency-Key']);
  if (!isRecord(body) || Object.keys(body).some((name) => name !== 'credential')) invalid(['body']);
  const credential = body.credential;
  if (!isRecord(credential) || Object.keys(credential).some((name) => name !== 'token'))
    invalid(['credential']);
  const token = credential.token;
  if (typeof token !== 'string' || !token.trim() || token.length > 4096)
    invalid(['credential.token']);
  return { account, key, token };
}
