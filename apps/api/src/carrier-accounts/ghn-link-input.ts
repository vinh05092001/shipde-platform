import { CanonicalApiException } from '../auth/auth.service';
import { record } from '../ghn/ghn-client';
import { uuid } from './carrier-account-input';

// Match the vault's hex encoding, including the full 128-bit GCM tag.
const sealedPhone = /^v1:[0-9a-f]{24}:[0-9a-f]{32}:(?:[0-9a-f]{2}){10,11}$/;

export function linkError(status: number, code: string, message: string): never {
  throw new CanonicalApiException(status, code, message, status === 503);
}
export const unavailable = () =>
  linkError(503, 'CARRIER_LINKING_UNAVAILABLE', 'Kết nối GHN bằng OTP chưa khả dụng.');
export const invalid = () =>
  linkError(400, 'VALIDATION_ERROR', 'Kiểm tra lại thông tin kết nối GHN.');
export function startInput(raw: unknown) {
  const b = record(raw);
  if (
    Object.keys(b).some(
      (k) => !['phone', 'shop_id', 'environment', 'alias', 'warehouse_id'].includes(k)
    )
  )
    invalid();
  const alias = typeof b.alias === 'string' ? b.alias.trim().normalize('NFC') : '';
  if (!alias || [...alias].length > 128 || /\p{Cc}/u.test(alias)) invalid();
  if (b.environment !== 'production' && b.environment !== 'sandbox') return invalid();
  if (
    typeof b.phone !== 'string' ||
    !/^0\d{9,10}$/.test(b.phone) ||
    typeof b.shop_id !== 'number' ||
    !Number.isSafeInteger(b.shop_id) ||
    b.shop_id < 1
  )
    return invalid();
  if (b.warehouse_id != null && (typeof b.warehouse_id !== 'string' || !uuid.test(b.warehouse_id)))
    return invalid();
  return {
    phone: b.phone,
    shop_id: String(b.shop_id),
    environment: b.environment,
    alias,
    warehouse_id: b.warehouse_id?.toLowerCase() ?? null,
  };
}
export function verifyInput(raw: unknown) {
  const b = record(raw);
  if (
    Object.keys(b).some((k) => !['link_id', 'otp'].includes(k)) ||
    typeof b.link_id !== 'string' ||
    b.link_id.length > 256 ||
    (b.otp !== undefined && (typeof b.otp !== 'string' || !/^\d{4,8}$/.test(b.otp)))
  )
    return invalid();
  const [id, sealed, ...rest] = b.link_id.split('.');
  if (!uuid.test(id) || !sealed || !sealedPhone.test(sealed) || rest.length) return invalid();
  return { id, sealed, otp: b.otp };
}
