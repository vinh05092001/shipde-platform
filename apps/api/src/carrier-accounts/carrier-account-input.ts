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

/** Canonical codes and the CAR-01 boundary aliases (case-sensitive), as an own-key allowlist. */
const CARRIERS = new Map<string, 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT'>([
  ['GHN', 'GHN'],
  ['GHTK', 'GHTK'],
  ['VIETTEL_POST', 'VIETTEL_POST'],
  ['VTP', 'VIETTEL_POST'],
  ['JT', 'JT'],
  ['JT_EXPRESS', 'JT'],
]);

function carrierOf(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const raw = (body as Record<string, unknown>).carrier_code;
  return typeof raw === 'string' ? CARRIERS.get(raw) : undefined;
}

export type ConnectRequest =
  | { partner: string }
  | {
      key: string;
      intent: ConnectIntent;
      credential: unknown;
      legacy_alias: string;
      /** D19: only an A1 replay may carry an alias longer than 128 code points once NFC. */
      replay_only: boolean;
    };

/**
 * A partner-only carrier is answered before any other field, including the credential, is read.
 * D11: older clients that omit the header or the new fields learn every missing name at once.
 */
export function connectRequest(body: unknown, key: unknown, viettelLive = false): ConnectRequest {
  const carrier = carrierOf(body);
  if (carrier === 'JT' || (carrier === 'VIETTEL_POST' && !viettelLive)) return { partner: carrier };
  const missing = key === undefined ? ['Idempotency-Key'] : [];
  if (body && typeof body === 'object' && !Array.isArray(body))
    missing.push(...CONNECT_FIELDS.filter((field) => !Object.hasOwn(body, field)));
  if (missing.length) invalid(missing, 'REQUIRED');
  const intent = connectInput(body);
  // A shallow copy taken once, so a retry validates the same token; it is checked only after the
  // caller is authorized (credentialToken), so a denied caller gets 403 whatever it holds.
  const raw = (body as Record<string, unknown>).credential;
  const credential = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : raw;
  // Main's A1 fingerprinted the alias trimmed but not NFC-normalized (legacyFingerprint).
  const legacy_alias = ((body as Record<string, unknown>).alias as string).trim();
  const replay_only = codePoints(intent.alias) > 128;
  return { key: idempotencyKey(key), intent, credential, legacy_alias, replay_only };
}

function idempotencyKey(key: unknown): string {
  if (typeof key !== 'string' || key.length < 16 || key.length > 128 || !/^[\x21-\x7e]+$/.test(key))
    invalid('Idempotency-Key');
  return key;
}

const codePoints = (value: string) => [...value].length;

/**
 * GHN or GHTK with an OBSERVE or ACTION request. D3: GHN needs its documented shop ID; GHTK has no
 * documented account identifier, so its reference stays null (pending) until verification. D4:
 * environment and whole-shop or warehouse scope are explicit; there is no production default.
 */
function connectInput(body: unknown) {
  const b = record(body, CONNECT_FIELDS, 'body');
  const carrier = carrierOf(b);
  const carrier_code =
    carrier === 'GHN' || carrier === 'GHTK' || carrier === 'VIETTEL_POST'
      ? carrier
      : invalid('carrier_code');
  const profile = b.permission_profile;
  const permission_profile =
    profile === 'OBSERVE' || profile === 'ACTION' ? profile : invalid('permission_profile');
  const trimmed = typeof b.alias === 'string' ? b.alias.trim() : '';
  const alias = trimmed.normalize('NFC');
  // D19: A1 limited the trimmed alias to 128 UTF-16 units before NFC; such a GHN OBSERVE request
  // must reach the replay lookup, and is refused there (aliasTooLong) if it is not a replay.
  const a1 = carrier_code === 'GHN' && permission_profile === 'OBSERVE' && trimmed.length <= 128;
  if (!alias || (codePoints(alias) > 128 && !a1) || /\p{Cc}/u.test(alias)) invalid('alias');
  if (b.environment !== 'sandbox' && b.environment !== 'production') invalid('environment');
  const ref = b.external_account_ref;
  if (carrier_code === 'GHTK' ? ref !== null : !isGhnShopId(ref)) invalid('external_account_ref');
  const scope = record(b.scope, ['shop_id', 'warehouse_id'], 'scope');
  // Fixed key order keeps the replay fingerprint independent of JSON property order.
  return {
    carrier_code,
    permission_profile,
    alias,
    environment: b.environment,
    external_account_ref: ref as string | null,
    shop_id: id(scope.shop_id, 'scope.shop_id'),
    warehouse_id: scope.warehouse_id === null ? null : id(scope.warehouse_id, 'scope.warehouse_id'),
  };
}

/** D19: a new command's alias must fit 128 code points once NFC-normalized. */
export function aliasTooLong(): never {
  invalid('alias');
}

/** The credential is validated only after authorization, so a denial never depends on it. */
export function credentialToken(raw: unknown): string {
  const token = record(raw, ['token'], 'credential').token;
  if (typeof token !== 'string' || !token.trim() || codePoints(token) > 4096)
    invalid('credential.token');
  return token;
}

const isGhnShopId = (ref: unknown) => typeof ref === 'string' && /^[1-9][0-9]{0,31}$/.test(ref);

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
export type SealIntent = ConnectIntent & { token: string };

/**
 * D19: A1 (main before this slice) accepted only GHN OBSERVE and fingerprinted this body, without
 * carrier_code and permission_profile and with the alias only trimmed. An identical retry of such
 * a command must replay it; any other shape has no legacy form.
 */
export function legacyFingerprint(
  request: { legacy_alias: string },
  sealed: SealIntent
): object | undefined {
  if (sealed.carrier_code !== 'GHN' || sealed.permission_profile !== 'OBSERVE') return undefined;
  return {
    alias: request.legacy_alias,
    environment: sealed.environment,
    external_account_ref: sealed.external_account_ref,
    shop_id: sealed.shop_id,
    warehouse_id: sealed.warehouse_id,
    token: sealed.token,
  };
}
