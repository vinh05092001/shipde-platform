import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolveBillingRenewalEnabled } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

const DAY = 86400000;
const VIETNAM_OFFSET = 7 * 3600000;
const MAX_CLOCK_SKEW = 10 * 60000;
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

/** The designated receiving account. Receipt intake needs only this and the webhook key (D15). */
export function receivingAccount() {
  const account = process.env.BILLING_BANK_ACCOUNT_NO ?? '';
  if (!/^[a-z0-9]{1,32}$/i.test(account))
    throw new CanonicalApiException(
      503,
      'SERVICE_UNAVAILABLE',
      'Chưa cấu hình tài khoản nhận tiền'
    );
  return account;
}

/** Bank instructions shown to the shop: the receiving account plus its QR display settings. */
export function bankConfig() {
  const account = receivingAccount();
  const bin = process.env.BILLING_BANK_BIN ?? '';
  const name = process.env.BILLING_BANK_ACCOUNT_NAME?.trim();
  if (!/^\d{6}$/.test(bin) || !name)
    throw new CanonicalApiException(
      503,
      'SERVICE_UNAVAILABLE',
      'Chưa cấu hình tài khoản nhận tiền'
    );
  return { bin, account, name };
}

/**
 * D9. SePay sends transactionDate as Vietnam wall-clock time without an offset
 * ("YYYY-MM-DD HH:mm:ss", Asia/Ho_Chi_Minh, UTC+7 all year). Returns the instant, or null when the
 * value is missing, malformed, not a real calendar time, or more than 10 minutes ahead of `now`.
 */
export function bankTransactionTime(value: unknown, now: Date): Date | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi, sec] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const local = new Date(Date.UTC(y, mo - 1, d, h, mi, sec));
  if (
    local.getUTCFullYear() !== y ||
    local.getUTCMonth() !== mo - 1 ||
    local.getUTCDate() !== d ||
    local.getUTCHours() !== h ||
    local.getUTCMinutes() !== mi ||
    local.getUTCSeconds() !== sec
  )
    return null;
  const instant = new Date(+local - VIETNAM_OFFSET);
  return +instant - +now > MAX_CLOCK_SKEW ? null : instant;
}

/** D10. Shop-facing renewal answers RENEWAL_NOT_ACTIVE until the operator opens it. */
export function assertRenewalOpen(env: NodeJS.ProcessEnv = process.env) {
  if (!resolveBillingRenewalEnabled(env))
    throw new CanonicalApiException(
      409,
      'RENEWAL_NOT_ACTIVE',
      'Chức năng gia hạn gói chưa mở. Vui lòng quay lại sau.'
    );
}

/**
 * D13. Minutes after an intent's transfer deadline during which a delayed bank notification may
 * still settle it (D9). The intent reads as CHECKING and the shop cannot open another request.
 */
export function settlementGraceMinutes(env: NodeJS.ProcessEnv = process.env) {
  const value = env.BILLING_SETTLEMENT_GRACE_MINUTES ?? '30';
  if (!/^\d{1,4}$/.test(value)) throw new Error('Invalid billing settlement grace period');
  return Number(value);
}
