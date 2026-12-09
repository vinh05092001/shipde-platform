export type OtpChannelName = 'email' | 'zns' | 'sms';
export interface DeliverySettings {
  SMTP_HOST?: string;
  SMTP_PORT?: number;
  SMTP_SECURE?: 'starttls' | 'tls';
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_FROM?: string;
  SMTP_TIMEOUT_MS?: number;
  OTP_CHANNEL_ORDER?: OtpChannelName[];
  ZNS_ACCESS_TOKEN?: string;
  ZNS_TEMPLATE_ID_OTP?: string;
  ESMS_API_KEY?: string;
  ESMS_SECRET_KEY?: string;
  ESMS_BRANDNAME?: string;
}

export function isMailbox(address: string) {
  return (
    address.length <= 254 &&
    /^[a-zA-Z0-9_+'%.-]+@[a-zA-Z0-9.-]+$/.test(address) &&
    !/\s/.test(address)
  );
}

export function parseSender(value: string) {
  if (/[\r\n\x00-\x1f\x7f]/.test(value)) return;
  const parts = /^([^<>]+)\s*<([^<>]+)>$/.exec(value);
  const address = parts ? parts[2] : value;
  if (isMailbox(address)) return { address, name: parts?.[1].trim() };
}

export function deliverySettings(
  env: NodeJS.ProcessEnv,
  errors: string[],
  service: 'api' | 'worker'
): DeliverySettings {
  const required =
    service === 'worker' &&
    env.NODE_ENV !== 'development' &&
    env.NODE_ENV !== 'test' &&
    env.NOTIFICATION_EMAIL_PROVIDER_MODE === 'smtp';
  function setting(key: string, valid: (s: string) => boolean = () => true) {
    const value = env[key];
    if (value?.trim() && valid(value)) return value;
    if (required || value?.trim()) errors.push(key);
    return undefined;
  }
  const number = (key: string, max: number) => {
    const value = setting(key, (s) => /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= max);
    return value ? Number(value) : undefined;
  };
  const order = (env.OTP_CHANNEL_ORDER ?? 'email').split(',').map((s) => s.trim());
  if (
    !order.every((s) => ['email', 'sms', 'zns'].includes(s)) ||
    new Set(order).size !== order.length
  )
    errors.push('OTP_CHANNEL_ORDER');
  const port = number('SMTP_PORT', 65535);
  const secure = setting(
    'SMTP_SECURE',
    (s) => s === 'starttls' || s === 'tls'
  ) as DeliverySettings['SMTP_SECURE'];
  if ((port === 587 && secure === 'tls') || (port === 465 && secure === 'starttls'))
    errors.push('SMTP_SECURE (use starttls on 587 and tls on 465)');
  return {
    SMTP_HOST: setting('SMTP_HOST', (s) => /^[a-z0-9.-]+$/i.test(s)),
    SMTP_PORT: port,
    SMTP_SECURE: secure,
    SMTP_USER: setting('SMTP_USER'),
    SMTP_PASS: setting('SMTP_PASS'),
    SMTP_FROM: setting('SMTP_FROM', (s) => !!parseSender(s)),
    SMTP_TIMEOUT_MS: number('SMTP_TIMEOUT_MS', 2147483647),
    OTP_CHANNEL_ORDER: order as OtpChannelName[],
    ZNS_ACCESS_TOKEN: env.ZNS_ACCESS_TOKEN?.trim(),
    ZNS_TEMPLATE_ID_OTP: env.ZNS_TEMPLATE_ID_OTP?.trim(),
    ESMS_API_KEY: env.ESMS_API_KEY?.trim(),
    ESMS_SECRET_KEY: env.ESMS_SECRET_KEY?.trim(),
    ESMS_BRANDNAME: env.ESMS_BRANDNAME?.trim(),
  };
}
