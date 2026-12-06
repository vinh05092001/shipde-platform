import { Injectable, Logger } from '@nestjs/common';
import type { IVerificationDeliveryAdapter, VerificationMessage } from '@shipde/contracts';

@Injectable()
export class DefaultVerificationAdapter implements IVerificationDeliveryAdapter {
  private readonly logger = new Logger(DefaultVerificationAdapter.name);

  async sendVerification(
    _message: Omit<VerificationMessage, 'sentAt'>
  ): Promise<{ success: boolean; messageId: string }> {
    const isProd = process.env.NODE_ENV === 'production';
    if (isProd) {
      this.logger.warn('[PRODUCTION] Verification provider unavailable. Delivery simulated.');
    } else {
      this.logger.log('[DEV/FALLBACK] Verification delivery simulated.');
    }

    return {
      success: true,
      messageId: `default-dispatch-${Date.now()}`,
    };
  }
}
