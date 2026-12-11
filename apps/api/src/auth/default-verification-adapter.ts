import { Injectable, Logger } from '@nestjs/common';
import {
  type AppConfig,
  formatStructuredLog,
  isProductionEnvironment,
  resolveEnvironmentMode,
} from '@shipde/config';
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

function missingSmtpFields(config: Partial<AppConfig> | undefined): string[] {
  const fields = [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASS',
    'SMTP_FROM',
    'SMTP_TIMEOUT_MS',
  ] as const;
  const missing: string[] = fields.filter((key) => !config?.[key]);
  if (config?.NOTIFICATION_EMAIL_PROVIDER_MODE !== 'smtp')
    missing.unshift('NOTIFICATION_EMAIL_PROVIDER_MODE');
  return missing;
}

/**
 * Selects the email/SMS verification provider (VERIFICATION_DELIVERY_PROVIDER).
 * - `stub` (default): development/test only; simulates delivery.
 * - `smtp`: FEAT-COM-10 delivery through the configured SMTP relay, with ZNS/SMS for phone OTP.
 *   It is selected only when the SMTP settings are complete.
 * In production with the stub, with an unknown value, or with `smtp` but incomplete settings, the API
 * still starts, logs one error, and uses UnavailableVerificationAdapter so verification flows
 * answer 503 VERIFICATION_UNAVAILABLE. In production it also fails the readiness probe.
 */
export function createVerificationAdapter(
  config: Partial<AppConfig> | undefined,
  env: NodeJS.ProcessEnv = process.env,
  logError: (line: string) => void = (line) => console.error(line)
): IVerificationDeliveryAdapter {
  const selected = env.VERIFICATION_DELIVERY_PROVIDER?.trim();
  const provider = selected || 'stub';
  const production = (config?.NODE_ENV ?? resolveEnvironmentMode(env)) === 'production';
  if (provider === 'stub' && !production) return new DefaultVerificationAdapter();
  const missing = missingSmtpFields(config);
  if (provider === 'smtp' && config && !missing.length)
    return new ProviderVerificationAdapter(config);
  const selectionProblem =
    provider === 'smtp'
      ? ''
      : !selected
        ? 'VERIFICATION_DELIVERY_PROVIDER is missing. Set it to smtp.'
        : provider === 'stub'
          ? 'VERIFICATION_DELIVERY_PROVIDER=stub cannot deliver in production. Set it to smtp.'
          : 'VERIFICATION_DELIVERY_PROVIDER is unsupported. Set it to smtp.';
  // Only fixed text and config field names; raw setting values never reach the startup log.
  const message = [
    'Verification delivery unavailable.',
    selectionProblem,
    missing.length ? `Check ${missing.join(', ')}.` : '',
    production ? 'Private readiness will report verification_delivery down.' : '',
  ]
    .filter(Boolean)
    .join(' ');
  logError(formatStructuredLog({ level: 'error', service: 'api', message }));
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
    if (isProductionEnvironment()) {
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
