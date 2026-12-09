import { Injectable, Logger } from '@nestjs/common';
import { type AppConfig, formatStructuredLog } from '@shipde/config';
import {
  maskNotificationEmail,
  type IVerificationDeliveryAdapter,
  type VerificationMessage,
} from '@shipde/contracts';
import { CanonicalApiException } from './auth.service';
import { VerificationDelivery } from './otp-channels';

/**
 * Used when no real email/SMS provider is available (prior P1 #19). The rest of the API keeps
 * running; every verification send fails visibly with a canonical 503 instead of claiming success.
 * `available` is read by /health/ready (`checks.verification_delivery`).
 */
export class UnavailableVerificationAdapter implements IVerificationDeliveryAdapter {
  readonly available = false;

  async sendVerification(
    _message: Omit<VerificationMessage, 'sentAt'>
  ): Promise<{ success: boolean; messageId: string }> {
    throw new CanonicalApiException(
      503,
      'VERIFICATION_UNAVAILABLE',
      'Chưa gửi được mã xác thực. Vui lòng thử lại sau.',
      true
    );
  }
}

/** True when every SMTP setting the shared client needs is present (FEAT-COM-10 D1). */
export function smtpCapable(config: Partial<AppConfig> | undefined): boolean {
  return Boolean(
    config?.NOTIFICATION_EMAIL_PROVIDER_MODE === 'smtp' &&
      config.SMTP_HOST &&
      config.SMTP_PORT &&
      config.SMTP_SECURE &&
      config.SMTP_USER &&
      config.SMTP_PASS &&
      config.SMTP_FROM &&
      config.SMTP_TIMEOUT_MS
  );
}

/**
 * Selects the email/SMS verification provider (VERIFICATION_DELIVERY_PROVIDER).
 * - `stub` (default): development/test only; simulates delivery.
 * - `smtp`: FEAT-COM-10 delivery through the configured SMTP relay, with ZNS/SMS for phone OTP.
 *   It is selected only when the SMTP settings are complete.
 * In production with the stub, with an unknown value, or with `smtp` but incomplete settings, the API
 * still starts, logs one error, and uses UnavailableVerificationAdapter so verification flows
 * answer 503 VERIFICATION_UNAVAILABLE.
 */
export function createVerificationAdapter(
  config: Partial<AppConfig> | undefined,
  env: NodeJS.ProcessEnv = process.env,
  logError: (line: string) => void = (line) => console.error(line)
): IVerificationDeliveryAdapter {
  const provider = env.VERIFICATION_DELIVERY_PROVIDER?.trim() || 'stub';
  const production = (config?.NODE_ENV ?? env.NODE_ENV) === 'production';
  if (provider === 'stub' && !production) return new DefaultVerificationAdapter();
  if (provider === 'smtp' && smtpCapable(config))
    return new ProviderVerificationAdapter(config as Partial<AppConfig>);
  logError(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message:
        provider === 'stub'
          ? 'VERIFICATION_DELIVERY_PROVIDER=stub cannot deliver in production; verification, OTP and account notices answer 503 VERIFICATION_UNAVAILABLE'
          : provider === 'smtp'
            ? 'VERIFICATION_DELIVERY_PROVIDER=smtp needs NOTIFICATION_EMAIL_PROVIDER_MODE=smtp and every SMTP setting; verification, OTP and account notices answer 503 VERIFICATION_UNAVAILABLE'
            : 'VERIFICATION_DELIVERY_PROVIDER has an unsupported value; verification, OTP and account notices answer 503 VERIFICATION_UNAVAILABLE',
    })
  );
  return new UnavailableVerificationAdapter();
}

/** FEAT-COM-10: real delivery through SMTP (email) and ZNS/SMS (phone OTP). */
export class ProviderVerificationAdapter implements IVerificationDeliveryAdapter {
  readonly available = true;
  private readonly logger = new Logger(ProviderVerificationAdapter.name);
  constructor(
    config: Partial<AppConfig>,
    private readonly delivery = new VerificationDelivery(config)
  ) {}

  async sendVerification(
    message: Omit<VerificationMessage, 'sentAt'>,
    verifiedAlternateRecipient?: string
  ): Promise<{ success: boolean; messageId: string }> {
    const result = await this.delivery.send(message, verifiedAlternateRecipient);
    const recipient =
      message.channel === 'email' ? maskNotificationEmail(message.recipient) : '***';
    this.logger.log(`Verification delivery ${result.outcome} for ${recipient}`);
    return result.outcome === 'SENT' && result.providerMessageId
      ? { success: true, messageId: result.providerMessageId }
      : { success: false, messageId: '' };
  }
}

@Injectable()
export class DefaultVerificationAdapter implements IVerificationDeliveryAdapter {
  private readonly logger = new Logger(DefaultVerificationAdapter.name);

  async sendVerification(
    _message: Omit<VerificationMessage, 'sentAt'>
  ): Promise<{ success: boolean; messageId: string }> {
    if (process.env.NODE_ENV === 'production') {
      // Never report a delivery that did not happen (startup should already have refused).
      this.logger.warn('[PRODUCTION] Verification provider unavailable. Nothing was delivered.');
      return { success: false, messageId: '' };
    }
    this.logger.log('[DEV/FALLBACK] Verification delivery simulated.');
    return {
      success: true,
      messageId: `default-dispatch-${Date.now()}`,
    };
  }
}
