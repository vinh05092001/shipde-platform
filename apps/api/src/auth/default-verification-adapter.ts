import { Injectable, Logger } from '@nestjs/common';
import type { AppConfig } from '@shipde/config';
import type { IVerificationDeliveryAdapter, VerificationMessage } from '@shipde/contracts';

/**
 * Selects the email/SMS verification provider (prior P1 #19). Only the development stub exists, so
 * production refuses to start rather than tell users "code sent" when nothing was sent. When a real
 * provider ships, it is added here under its own VERIFICATION_DELIVERY_PROVIDER value.
 */
export function createVerificationAdapter(
  config: Pick<AppConfig, 'NODE_ENV'> | undefined,
  env: NodeJS.ProcessEnv = process.env
): IVerificationDeliveryAdapter {
  const provider = env.VERIFICATION_DELIVERY_PROVIDER?.trim() || 'stub';
  if (provider !== 'stub') {
    throw new Error(
      'VERIFICATION_DELIVERY_PROVIDER: unsupported value; the only implemented provider is "stub"'
    );
  }
  if ((config?.NODE_ENV ?? env.NODE_ENV) === 'production') {
    throw new Error(
      'VERIFICATION_DELIVERY_PROVIDER: production needs a real email/SMS verification provider; ' +
        'the "stub" adapter does not deliver messages'
    );
  }
  return new DefaultVerificationAdapter();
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
