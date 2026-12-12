import { sessionFetch } from '@/lib/session-transport';
import { API_BASE, headers, isObject, isUuid } from './api';
import type { Environment } from './form';

const BASE = API_BASE + '/api/v1/carrier-accounts/ghn-link';
export type Challenge = {
  link_id: string;
  masked_phone: string;
  expires_at: number;
  resend_at: number;
};
export type LinkOutcome = { status: 'RECONCILE' } | { status: 'CONNECTED'; account_id: string };
export type LinkIntent = {
  phone: string;
  shop_id: number;
  environment: Environment;
  alias: string;
  warehouse_id?: string;
};

const messages = {
  OTP_NOT_VALID: 'Mã xác thực không đúng. Kiểm tra mã rồi nhập lại.',
  OTP_EXPIRED: 'Mã đã hết hạn. Hãy gửi lại mã.',
  OTP_ATTEMPT_LIMIT: 'Đã quá số lần xác nhận. Hãy yêu cầu mã mới.',
  OTP_RESEND_COOLDOWN: 'Vui lòng chờ trước khi gửi lại mã.',
  CLIENT_NOT_BELONG_OF_SHOP:
    'Số điện thoại không phải của chủ cửa hàng GHN. Kiểm tra số điện thoại và mã cửa hàng.',
  LINK_NOT_FOUND: 'Không còn tìm thấy yêu cầu. Hãy gửi mã mới.',
  LINK_RECONCILING: 'Kết nối đang chờ đối chiếu với GHN.',
  CARRIER_LINKING_UNAVAILABLE: 'Kết nối bằng OTP chưa khả dụng. Bạn có thể dùng API token GHN.',
  VALIDATION_ERROR: 'Kiểm tra lại thông tin kết nối GHN.',
  CARRIER_ACCOUNT_ALIAS_CONFLICT: 'Tên gợi nhớ này đã được dùng. Chọn tên khác.',
  USER_ERR_COMMON: 'GHN chưa chấp nhận yêu cầu. Kiểm tra thông tin cửa hàng.',
  CARRIER_STORE_ALREADY_LINKED: 'Cửa hàng GHN đã liên kết với shop khác trên Ship Dễ.',
  EXPIRED_SESSION: 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.',
  FORBIDDEN: 'Bạn không có quyền kết nối tài khoản này.',
  UNKNOWN: 'Chưa xác nhận được kết quả từ GHN.',
} as const;

type ErrorCode = keyof typeof messages;
export class LinkFailure extends Error {
  constructor(readonly code: ErrorCode) {
    super(messages[code]);
  }
}

export function decodeAvailability(body: unknown): Environment[] {
  if (!isObject(body) || !isObject(body.data) || !Array.isArray(body.data.environments)) return [];
  const envs = body.data.environments;
  if (envs.some((env) => env !== 'sandbox' && env !== 'production')) return [];
  return [...new Set(envs as Environment[])];
}

function timestamp(value: unknown) {
  return typeof value === 'string' ? Date.parse(value) : NaN;
}

export function decodeChallenge(data: unknown): Challenge | null {
  if (!isObject(data)) return null;
  const expires_at = timestamp(data.expires_at);
  const resend_at = timestamp(data.resend_at);
  const { link_id, masked_phone, ttl } = data;
  if (
    typeof link_id !== 'string' ||
    !link_id ||
    link_id.length > 256 ||
    typeof masked_phone !== 'string' ||
    !/^[•*]+\s?\d{4}$/.test(masked_phone) ||
    typeof ttl !== 'number' ||
    !Number.isSafeInteger(ttl) ||
    ttl < 1 ||
    !Number.isFinite(expires_at) ||
    !Number.isFinite(resend_at)
  )
    return null;
  return { link_id, masked_phone, expires_at, resend_at };
}

export function decodeOutcome(data: unknown): LinkOutcome | null {
  if (!isObject(data)) return null;
  if (data.status === 'RECONCILE') return { status: 'RECONCILE' };
  return data.status === 'CONNECTED' && isUuid(data.account_id)
    ? { status: 'CONNECTED', account_id: data.account_id as string }
    : null;
}

export async function availableEnvironments(token: string | null, signal: AbortSignal) {
  try {
    const reply = await sessionFetch(BASE + '/availability', {
      headers: headers(token),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    return reply.status === 200 ? decodeAvailability(await reply.json()) : [];
  } catch {
    return [];
  }
}

async function command<T>(
  token: string | null,
  path: 'otp' | 'verify',
  body: object,
  decode: (data: unknown) => T | null
): Promise<T> {
  const response = await sessionFetch(BASE + '/' + path, {
    method: 'POST',
    headers: headers(token),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify(body),
  }).catch(() => {
    throw new LinkFailure('UNKNOWN');
  });
  if (response.status === 401) throw new LinkFailure('EXPIRED_SESSION');
  if (response.status === 403) throw new LinkFailure('FORBIDDEN');
  const envelope: unknown = await response.json().catch(() => null);
  if (response.status !== 200) {
    const code = isObject(envelope) && isObject(envelope.error) ? envelope.error.code : null;
    if (
      (response.status === 503 && code === 'CARRIER_LINKING_UNAVAILABLE') ||
      ([400, 404, 409, 410, 429].includes(response.status) &&
        typeof code === 'string' &&
        Object.hasOwn(messages, code) &&
        code !== 'CARRIER_LINKING_UNAVAILABLE')
    )
      throw new LinkFailure(code as ErrorCode);
    throw new LinkFailure('UNKNOWN');
  }
  const result = isObject(envelope) ? decode(envelope.data) : null;
  if (result === null) throw new LinkFailure('UNKNOWN');
  return result;
}

export const sendGhnOtp = (token: string | null, body: LinkIntent) =>
  command(token, 'otp', body, decodeChallenge);
export const verifyGhnOtp = (token: string | null, link_id: string, otp: string) =>
  command(token, 'verify', { link_id, otp }, decodeOutcome);
export const checkGhnLink = (token: string | null, link_id: string) =>
  command(token, 'verify', { link_id }, decodeOutcome);
export const GHN_OTP_MIN_LENGTH = 4;
export const GHN_OTP_MAX_LENGTH = 8;
export const isGhnOtp = (value: string) =>
  value.length >= GHN_OTP_MIN_LENGTH && value.length <= GHN_OTP_MAX_LENGTH && /^\d+$/.test(value);
export const secondsLeft = (until: number, now: number) =>
  Math.max(0, Math.ceil((until - now) / 1000));

export function validateLinkIntent(phone: string, shop: string) {
  if (!/^0\d{9,10}$/.test(phone)) return 'Nhập số điện thoại chủ cửa hàng GHN bắt đầu bằng 0.';
  if (!/^[1-9]\d{0,15}$/.test(shop) || !Number.isSafeInteger(Number(shop)))
    return 'Nhập mã cửa hàng GHN hợp lệ, chỉ gồm chữ số.';
  return null;
}
