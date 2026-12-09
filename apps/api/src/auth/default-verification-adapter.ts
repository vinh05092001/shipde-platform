import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AppConfig } from '@shipde/config';
import {
  maskNotificationEmail,
  type IVerificationDeliveryAdapter,
  type VerificationMessage,
} from '@shipde/contracts';
import { APP_CONFIG } from '../config.token';
import { VerificationDelivery } from './otp-channels';

@Injectable()
export class DefaultVerificationAdapter implements IVerificationDeliveryAdapter {
  private readonly logger = new Logger(DefaultVerificationAdapter.name);
  private readonly delivery: VerificationDelivery;
  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.delivery = new VerificationDelivery(config);
  }

  async sendVerification(message: VerificationMessage, verifiedAlternateRecipient?: string) {
    const result = await this.delivery.send(message, verifiedAlternateRecipient);
    const recipient =
      message.channel === 'email' ? maskNotificationEmail(message.recipient) : '***';
    this.logger.log(`Verification delivery ${result.outcome} for ${recipient}`);
    return result.outcome === 'SENT'
      ? { success: true, messageId: result.providerMessageId }
      : { success: false, messageId: '' };
  }
}
