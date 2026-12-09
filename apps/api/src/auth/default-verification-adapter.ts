import { Injectable, Logger } from '@nestjs/common';
import {
  type AppConfig,
  formatStructuredLog,
  isProductionEnvironment,
  resolveEnvironmentMode,
} from '@shipde/config';
import { CanonicalApiException } from './auth.service';
import type { IVerificationDeliveryAdapter, VerificationMessage } from '@shipde/contracts';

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

/**
 * Selects the email/SMS verification provider (VERIFICATION_DELIVERY_PROVIDER). Only the development
 * stub exists. In production, or with an unknown value, the API still starts, logs one error, and
 * uses UnavailableVerificationAdapter so verification flows answer 503 VERIFICATION_UNAVAILABLE.
 */
export function createVerificationAdapter(
  config: Pick<AppConfig, 'NODE_ENV'> | undefined,
  env: NodeJS.ProcessEnv = process.env,
  logError: (line: string) => void = (line) => console.error(line)
): IVerificationDeliveryAdapter {
  const provider = env.VERIFICATION_DELIVERY_PROVIDER?.trim() || 'stub';
  const production = (config?.NODE_ENV ?? resolveEnvironmentMode(env)) === 'production';
  if (provider === 'stub' && !production) return new DefaultVerificationAdapter();
  logError(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message:
        provider === 'stub'
          ? 'VERIFICATION_DELIVERY_PROVIDER=stub cannot deliver in production; verification, OTP and account notices answer 503 VERIFICATION_UNAVAILABLE'
          : 'VERIFICATION_DELIVERY_PROVIDER has an unsupported value; verification, OTP and account notices answer 503 VERIFICATION_UNAVAILABLE',
    })
  );
  return new UnavailableVerificationAdapter();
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
