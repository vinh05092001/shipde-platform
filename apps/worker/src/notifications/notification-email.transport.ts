import { Injectable, Inject } from '@nestjs/common';
import { type AppConfig, sendSmtp } from '@shipde/config';
import { NotificationDeliveryState } from '@shipde/contracts';
import { APP_CONFIG } from '../config.token';

export interface NotificationEmailDispatchInput {
  to: string;
  subject: string;
  body: string;
  submissionId: string;
  correlationId: string;
}

export interface NotificationEmailDispatchResult {
  outcome: Extract<NotificationDeliveryState, 'SENT' | 'FAILED' | 'UNKNOWN' | 'NOT_CONFIGURED'>;
  providerMessageId?: string | null;
  errorCode?: string | null;
}

export interface INotificationEmailTransport {
  send(input: NotificationEmailDispatchInput): Promise<NotificationEmailDispatchResult>;
}

export const NOTIFICATION_EMAIL_TRANSPORT = 'NOTIFICATION_EMAIL_TRANSPORT';

/**
 * FEAT-COM-09 D5 — Dedicated Worker Notification Mail Adapter.
 * Explicitly NEVER reuses apps/api/src/auth/default-verification-adapter.ts.
 * Missing provider configuration returns truthful NOT_CONFIGURED (never simulated success).
 */
@Injectable()
export class NotificationEmailTransport implements INotificationEmailTransport {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  send(input: NotificationEmailDispatchInput): Promise<NotificationEmailDispatchResult> {
    return sendSmtp(this.config, input);
  }
}
