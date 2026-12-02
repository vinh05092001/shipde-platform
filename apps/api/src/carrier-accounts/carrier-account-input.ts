import { CanonicalApiException } from '../auth/auth.service';

export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Field names only: submitted values, including the credential, never enter an error.
function invalid(field: string | string[], code = 'INVALID_VALUE'): never {
  const fields = [field]
    .flat()
    .map((name) => ({ field: name, code, message: 'Kiểm tra trường này' }));
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu kết nối không hợp lệ',
    false,
    undefined,
    fields
  );
}

function record(value: unknown, fields: string[], name: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(name);
  if (Object.keys(value).some((key) => !fields.includes(key))) invalid(name);
  return value as Record<string, unknown>;
}

function id(value: unknown, field: string) {
  if (typeof value !== 'string' || !uuid.test(value)) invalid(field);
  return value.toLowerCase();
}

export function profileInput(accountId: string, body: unknown): 'OBSERVE' | 'ACTION' {
  id(accountId, 'id');
  const { permission_profile } = record(body, ['permission_profile'], 'body');
  if (permission_profile !== 'OBSERVE' && permission_profile !== 'ACTION')
    invalid('permission_profile');
  return permission_profile;
}

const CONNECT_FIELDS = [
  'carrier_code',
  'permission_profile',
  'alias',
  'environment',
  'scope',
  'external_account_ref',
  'credential',
];

/** D11: older clients that omit the header or the new fields learn every missing name at once. */
export function connectRequest(body: unknown, key: unknown) {
  const missing = key === undefined ? ['Idempotency-Key'] : [];
  if (body && typeof body === 'object' && !Array.isArray(body))
    missing.push(...CONNECT_FIELDS.filter((field) => !(field in body)));
  if (missing.length) invalid(missing, 'REQUIRED');
  return { key: idempotencyKey(key), intent: connectInput(body) };
}

function idempotencyKey(key: unknown): string {
  if (typeof key !== 'string' || key.length < 16 || key.length > 128 || !/^[\x21-\x7e]+$/.test(key))
    invalid('Idempotency-Key');
  return key;
}

/**
 * A1 accepts GHN OBSERVE only. D3: GHN shop ID is required. D4: environment and whole-shop or
 * warehouse scope are explicit; there is no production default.
 */
function connectInput(body: unknown) {
  const b = record(body, CONNECT_FIELDS, 'body');
  if (b.carrier_code !== 'GHN') invalid('carrier_code');
  if (b.permission_profile !== 'OBSERVE') invalid('permission_profile');
  const alias = typeof b.alias === 'string' ? b.alias.trim() : '';
  if (!alias || alias.length > 128 || /\p{Cc}/u.test(alias)) invalid('alias');
  if (b.environment !== 'sandbox' && b.environment !== 'production') invalid('environment');
  const ref = b.external_account_ref;
  if (typeof ref !== 'string' || !/^[1-9][0-9]{0,31}$/.test(ref)) invalid('external_account_ref');
  const scope = record(b.scope, ['shop_id', 'warehouse_id'], 'scope');
  const credential = record(b.credential, ['token'], 'credential');
  const token = credential.token;
  if (typeof token !== 'string' || !token.trim() || token.length > 4096)
    invalid('credential.token');
  // Fixed key order keeps the replay fingerprint independent of JSON property order.
  return {
    alias,
    environment: b.environment,
    external_account_ref: ref,
    shop_id: id(scope.shop_id, 'scope.shop_id'),
    warehouse_id: scope.warehouse_id === null ? null : id(scope.warehouse_id, 'scope.warehouse_id'),
    token,
  };
}

function positive(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

/** Page and PageSize as published: page >= 1, 1 <= page_size <= 200, default 50. */
export function pageInput(page: unknown, pageSize: unknown) {
  const size = positive(pageSize, 50, 200, 'page_size');
  return { page: positive(page, 1, 100000, 'page'), page_size: size };
}

export type ConnectIntent = ReturnType<typeof connectInput>;
