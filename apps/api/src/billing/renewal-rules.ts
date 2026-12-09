import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';

const DAY = 86400000;
const VIETNAM_OFFSET = 7 * 3600000;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function paymentCode() {
  return 'SD' + Array.from(randomBytes(8), (byte) => ALPHABET[byte & 31]).join('');
}

export function extractCode(code: unknown, content: string) {
  const codes = new Set(content.toUpperCase().match(/(?<![A-Z0-9])SD[A-Z2-7]{8}(?![A-Z0-9])/g));
  if (typeof code === 'string' && /^SD[A-Z2-7]{8}$/i.test(code)) codes.add(code.toUpperCase());
  return codes.size === 1 ? [...codes][0] : null;
}

export function authorizeSePay(header?: string, key = process.env.SEPAY_WEBHOOK_API_KEY) {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  if (!key?.trim() || !header || !timingSafeEqual(digest(header), digest('Apikey ' + key)))
    throw new CanonicalApiException(401, 'UNAUTHENTICATED', 'Thông tin xác thực không hợp lệ');
}

export function priceTotal(net: number, treatment: string) {
  const rate = { VAT8: 8n, VAT10: 10n, KCT: 0n }[treatment];
  if (rate === undefined) throw new Error('Unsupported VAT treatment');
  return net + Number((BigInt(net) * rate + 50n) / 100n);
}

export function transferDecision(direction: string, amount: number, expected: number | null) {
  if (direction !== 'in') return 'IGNORE';
  if (expected === null) return 'UNMATCHED';
  return amount === expected ? 'PAID' : 'MISMATCH';
}

export function periodAfterPayment(now: Date, end: Date | null, months: number) {
  const period_start = end && end > now ? end : now;
  const local = new Date(+period_start + VIETNAM_OFFSET);
  const day = local.getUTCDate();
  local.setUTCMonth(local.getUTCMonth() + months + 1, 0);
  local.setUTCDate(Math.min(day, local.getUTCDate()));
  return { period_start, period_end: new Date(+local - VIETNAM_OFFSET) };
}

export function graceDays() {
  const value = process.env.BILLING_GRACE_DAYS ?? '7';
  if (!/^\d{1,4}$/.test(value)) throw new Error('Invalid billing grace period');
  return Number(value);
}

export function graceCutoff(now: Date, days: number) {
  return new Date(+now - days * DAY);
}

export function subscriptionStatus(end: Date, now: Date, days: number) {
  if (end > now) return 'ACTIVE';
  return end > graceCutoff(now, days) ? 'GRACE' : 'EXPIRED';
}

export function bankConfig() {
  const bin = process.env.BILLING_BANK_BIN ?? '';
  const account = process.env.BILLING_BANK_ACCOUNT_NO ?? '';
  const name = process.env.BILLING_BANK_ACCOUNT_NAME?.trim();
  if (!/^\d{6}$/.test(bin) || !/^[a-z0-9]{1,32}$/i.test(account) || !name)
    throw new CanonicalApiException(
      503,
      'SERVICE_UNAVAILABLE',
      'Chưa cấu hình tài khoản nhận tiền'
    );
  return { bin, account, name };
}
