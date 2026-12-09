import { randomUUID } from 'node:crypto';
import {
  sendSmtp,
  type AppConfig,
  type DeliveryResult,
  type EmailContent,
  type OtpChannelName,
} from '@shipde/config';
import type { VerificationMessage } from '@shipde/contracts';

type Otp = { email?: string; phone?: string; code: string };
export interface OtpChannel {
  send(otp: Otp): Promise<DeliveryResult>;
}
const unavailable: DeliveryResult = {
  outcome: 'NOT_CONFIGURED',
  errorCode: 'PROVIDER_NOT_CONFIGURED',
};
const rejected: DeliveryResult = { outcome: 'FAILED', errorCode: 'PROVIDER_REJECTED' };
const unknown: DeliveryResult = { outcome: 'UNKNOWN', errorCode: 'PROVIDER_RESULT_UNKNOWN' };
type Post = (url: string, options: RequestInit) => Promise<Response>;

export class VerificationDelivery {
  private readonly channels: Record<OtpChannelName, OtpChannel>;
  constructor(
    private readonly config: Partial<AppConfig>,
    private readonly mail: (content: EmailContent) => Promise<DeliveryResult> = (content) =>
      sendSmtp(config, content),
    private readonly post: Post = fetch
  ) {
    this.channels = {
      email: {
        send: async (otp) =>
          otp.email
            ? this.mail({ to: otp.email, subject: 'Mã xác thực Ship Dễ', body: otp.code })
            : unavailable,
      },
      zns: { send: (otp) => this.sendPhone('zns', otp.phone, otp.code) },
      sms: {
        send: (otp) =>
          this.sendPhone('sms', otp.phone, 'Ma xac thuc ShipDe cua ban la ' + otp.code),
      },
    };
  }

  async send(message: VerificationMessage, verifiedAlternate?: string): Promise<DeliveryResult> {
    if (!message.otp) {
      if (message.channel === 'phone') {
        if (!message.link) return unavailable;
        let label: string;
        switch (message.purpose) {
          case 'invitation':
            label = 'Loi moi tham gia ShipDe';
            break;
          case 'password_reset':
            label = 'Thiet lap mat khau ShipDe';
            break;
          case 'account_exists':
            label = 'Tai khoan ShipDe da ton tai';
            break;
          default:
            return unavailable;
        }
        return this.sendPhone('sms', message.recipient, `${label}: ${message.link}`).catch(
          () => unknown
        );
      }
      const body = message.link || message.token;
      if (!body) return unavailable;
      const subject =
        message.purpose === 'password_reset'
          ? 'Đặt lại mật khẩu Ship Dễ'
          : message.purpose === 'invitation'
            ? 'Lời mời tham gia Ship Dễ'
            : message.purpose === 'account_exists'
              ? 'Tài khoản Ship Dễ đã tồn tại'
              : 'Xác thực tài khoản Ship Dễ';
      return this.mail({ to: message.recipient, subject, body });
    }
    const otp: Otp = { code: message.otp, [message.channel]: message.recipient };
    if (verifiedAlternate && message.purpose === 'login_otp')
      otp[message.channel === 'email' ? 'phone' : 'email'] = verifiedAlternate;
    let result = unavailable;
    for (const name of this.channelOrder(message.channel)) {
      try {
        result = await this.channels[name].send(otp);
      } catch {
        return unknown;
      }
      if (result.outcome === 'UNKNOWN' || result.outcome === 'SENT') break;
    }
    return result;
  }

  /**
   * FEAT-COM-10 D3: a phone recipient uses the phone channels first, in their configured relative
   * order (ZNS then SMS when the order names neither, e.g. the `email` default), and only then
   * email, which is eligible only for a login OTP to the same user's verified address. An email
   * recipient follows the configured order, which always includes its own email channel.
   */
  private channelOrder(primary: VerificationMessage['channel']): OtpChannelName[] {
    const order = this.config.OTP_CHANNEL_ORDER ?? ['email'];
    const phone = order.filter((name) => name !== 'email');
    if (primary === 'phone')
      return [...(phone.length ? phone : (['zns', 'sms'] as const)), 'email'];
    return order.includes('email') ? order : [...order, 'email'];
  }

  private async sendPhone(
    channel: 'zns' | 'sms',
    recipient: string | undefined,
    content: string
  ): Promise<DeliveryResult> {
    const phone = recipient?.replace(/^(?:0|\+84)/, '84');
    if (!phone || !/^84[35789]\d{8}$/.test(phone)) return unavailable;
    const c = this.config;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const id = randomUUID().replaceAll('-', '');
    let url: string;
    let body;
    if (channel === 'zns') {
      if (!c.ZNS_ACCESS_TOKEN || !c.ZNS_TEMPLATE_ID_OTP) return unavailable;
      url = 'https://business.openapi.zalo.me/message/template';
      headers.access_token = c.ZNS_ACCESS_TOKEN;
      body = {
        phone,
        template_id: c.ZNS_TEMPLATE_ID_OTP,
        template_data: { otp: content },
        tracking_id: id,
      };
    } else {
      if (!c.ESMS_API_KEY || !c.ESMS_SECRET_KEY || !c.ESMS_BRANDNAME) return unavailable;
      url = 'https://rest.esms.vn/MainService.svc/json/SendMultipleMessage_V4_post_json/';
      body = {
        Phone: phone,
        Content: content,
        ApiKey: c.ESMS_API_KEY,
        SecretKey: c.ESMS_SECRET_KEY,
        Brandname: c.ESMS_BRANDNAME,
        SmsType: '2',
        RequestId: id,
      };
    }
    const response = await this.post(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if ([401, 403, 404].includes(response.status)) return rejected;
    if (!response.ok && ![400, 422].includes(response.status)) return unknown;
    const data = (await response.json()) as {
      error?: number;
      CodeResult?: string | number;
      data?: { msg_id?: unknown };
      SMSID?: unknown;
    } | null;
    if (!data) return unknown;
    const code = channel === 'zns' ? data.error : data.CodeResult;
    if (typeof code !== 'number' && typeof code !== 'string') return unknown;
    const providerId = channel === 'zns' ? data.data?.msg_id : data.SMSID;
    if (String(code) === (channel === 'zns' ? '0' : '100'))
      return response.ok && typeof providerId === 'string' && providerId.trim()
        ? { outcome: 'SENT', providerMessageId: providerId }
        : unknown;
    // These codes identify explicit authorization, recipient, template and brand rejections.
    const refusalCodes =
      channel === 'zns'
        ? [
            '-101',
            '-102',
            '-103',
            '-104',
            '-108',
            '-109',
            '-110',
            '-111',
            '-112',
            '-115',
            '-116',
            '-117',
            '-118',
            '-120',
            '-124',
            '-131',
            '-135',
            '-139',
            '-140',
            '-141',
            '-144',
          ]
        : ['99', '101', '102', '103', '104', '108', '118', '140', '146', '177'];
    return refusalCodes.includes(String(code)) ? rejected : unknown;
  }
}
