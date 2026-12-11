import { ghnOrigin } from '@shipde/config';
import { boundedText } from '../tracking-poll/ghn-tracking-answer';
import { record } from './ghn-client';
import type { GhnCredentials } from './ghn-credentials';

type Refusal = { kind: 'REFUSED'; code: string; reason: string | null };
const unknown = { kind: 'UNKNOWN' } as const;

export class GhnAffiliate {
  private readonly origin: string;
  constructor(
    base: string,
    private readonly fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch
  ) {
    const origin = ghnOrigin(base);
    if (!origin) throw new Error('Invalid GHN affiliate origin');
    this.origin = origin;
  }

  private async post(
    partner: GhnCredentials,
    path: 'affiliateOTP' | 'affiliateCreateWithShop',
    body: { phone: string; language: 'vi' } | { phone: string; otp: string; shop_id: number }
  ) {
    try {
      const response = await this.fetcher(this.origin + '/shiip/public-api/v2/shop/' + path, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
        headers: {
          'Content-Type': 'application/json',
          Token: partner.token,
          ShopId: partner.shopId,
        },
        body: JSON.stringify(body),
      });
      if (![200, 400].includes(response.status)) {
        await response.body?.cancel();
        return unknown;
      }
      const envelope = record(JSON.parse((await boundedText(response)) ?? 'null'));
      if (response.status === 200 && envelope.code === 200 && Object.hasOwn(envelope, 'data'))
        return { kind: 'OK' as const, data: envelope.data };
      const code = envelope.code_message;
      if (
        response.status !== 400 ||
        envelope.code !== 400 ||
        typeof code !== 'string' ||
        !['OTP_NOT_VALID', 'OTP_EXPIRED', 'CLIENT_NOT_BELONG_OF_SHOP', 'USER_ERR_COMMON'].includes(
          code
        )
      )
        return unknown;
      const message = envelope.code_message_value ?? envelope.message;
      const reason =
        typeof message === 'string' &&
        message.length <= 512 &&
        !/\p{Cc}/u.test(message) &&
        ![body.phone, partner.token, ...('otp' in body ? [body.otp] : [])].some((secret) =>
          message.includes(secret)
        ) &&
        !/\d(?:[\s.()-]*\d){8}/.test(message)
          ? message
          : null;
      return { kind: 'REFUSED', code, reason } satisfies Refusal;
    } catch {
      return unknown;
    }
  }

  async sendOtp(partner: GhnCredentials, phone: string) {
    const answer = await this.post(partner, 'affiliateOTP', { phone, language: 'vi' });
    if (answer.kind !== 'OK') return answer;
    const ttl = record(answer.data).TTL;
    return typeof ttl === 'number' &&
      Number.isSafeInteger(ttl) &&
      ttl > 0 &&
      Number.isFinite(new Date(Date.now() + ttl * 1000).valueOf())
      ? { kind: 'SENT' as const, ttl }
      : unknown;
  }

  async join(partner: GhnCredentials, phone: string, otp: string, shop_id: number) {
    const answer = await this.post(partner, 'affiliateCreateWithShop', { phone, otp, shop_id });
    if (answer.kind !== 'OK') return answer;
    return answer.data === null ? { kind: 'GRANTED' as const } : unknown;
  }
}
