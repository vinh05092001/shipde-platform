import { NotificationDeliveryStateEnum, OutboxStatusEnum } from '@prisma/client';
import {
  NOTIFICATION_EVENT,
  buildDeliveryRetryOutboxKey,
  buildProviderSubmissionId,
  maskNotificationEmail,
} from '@shipde/contracts';
import { AppConfig, resolveNotificationDeliveryConfig } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { INotificationEmailTransport } from './notification-email.transport';
import { recordAudit } from './notification.audit';

export interface EmailContext {
  prisma: PrismaService;
  config: AppConfig;
  transport: INotificationEmailTransport;
}

/** Sends one claimed attempt and saves its result. Returns null when the result was not saved. */
export async function executeClaimedEmailAttempt(
  ctx: EmailContext,
  params: {
    deliveryId: string;
    merchantId: string;
    notificationId: string;
    attemptCount: number;
    submissionId: string;
    recipientEmail: string;
    subject: string;
    body: string;
    correlationId: string;
    now: Date;
    exhaustedOnFail: boolean;
  }
): Promise<NotificationDeliveryStateEnum | null> {
  let res: {
    outcome: 'SENT' | 'FAILED' | 'UNKNOWN' | 'NOT_CONFIGURED';
    providerMessageId?: string | null;
    errorCode?: string | null;
  };

  try {
    res = await ctx.transport.send({
      to: params.recipientEmail,
      subject: params.subject,
      body: params.body,
      submissionId: params.submissionId,
      correlationId: params.correlationId,
    });
  } catch {
    // D5 P1 #2: Transport exception after potential send MUST resolve to UNKNOWN (never stuck IN_FLIGHT)
    res = {
      outcome: 'UNKNOWN',
      providerMessageId: null,
      errorCode: 'TRANSPORT_EXCEPTION_UNKNOWN',
    };
  }

  const finalizeWhere = {
    id: params.deliveryId,
    state: NotificationDeliveryStateEnum.IN_FLIGHT,
    attempts: params.attemptCount,
    provider_submission_id: params.submissionId,
  };

  let next: {
    state: NotificationDeliveryStateEnum;
    last_error_code: string | null;
    provider_message_id?: string;
    sent_at?: Date;
  };
  if (res.outcome === 'NOT_CONFIGURED') {
    next = {
      state: NotificationDeliveryStateEnum.NOT_CONFIGURED,
      last_error_code: res.errorCode || 'EMAIL_PROVIDER_NOT_CONFIGURED',
    };
  } else if (res.outcome === 'SENT' && res.providerMessageId) {
    next = {
      state: NotificationDeliveryStateEnum.SENT,
      last_error_code: null,
      provider_message_id: res.providerMessageId,
      sent_at: params.now,
    };
  } else if (res.outcome === 'FAILED') {
    next = {
      state: params.exhaustedOnFail
        ? NotificationDeliveryStateEnum.DEAD_LETTER
        : NotificationDeliveryStateEnum.FAILED,
      last_error_code: res.errorCode || 'EMAIL_DELIVERY_FAILED',
    };
  } else {
    next = {
      state: NotificationDeliveryStateEnum.UNKNOWN,
      last_error_code: res.errorCode || 'MISSING_PROVIDER_MESSAGE_ID',
    };
  }

  // One transaction: the state, its audit entry and (for FAILED) the stored next attempt.
  return ctx.prisma.$transaction(async (tx) => {
    const finalized = await tx.notificationChannelDelivery.updateMany({
      where: finalizeWhere,
      data: next,
    });
    if (finalized.count === 0) {
      // Recovery or an operator already took over this attempt: record what the provider said,
      // but never as a saved outcome.
      await recordAudit(tx, params.merchantId, {
        action: 'NOTIFICATION_EMAIL_LATE_RESULT_NOT_SAVED',
        entityId: params.notificationId,
        newValue: {
          committed: false,
          delivery_id: params.deliveryId,
          channel: 'email',
          attempt: params.attemptCount,
          provider_submission_id: params.submissionId,
          observed_outcome: res.outcome,
          observed_provider_message_id: res.providerMessageId ?? null,
          correlation_id: params.correlationId,
        },
        reason: 'Provider result arrived after this attempt was superseded; nothing was changed',
      });
      return null;
    }

    if (next.state === NotificationDeliveryStateEnum.DEAD_LETTER) {
      await recordAudit(tx, params.merchantId, {
        action: 'NOTIFICATION_EMAIL_DEAD_LETTERED',
        entityId: params.notificationId,
        newValue: {
          delivery_id: params.deliveryId,
          channel: 'email',
          attempts: params.attemptCount,
          last_error_code: next.last_error_code,
          recipient_email_masked: maskNotificationEmail(params.recipientEmail),
          correlation_id: params.correlationId,
        },
        reason: 'Email delivery exhausted configured attempts and moved to DEAD_LETTER',
      });
    }

    if (next.state === NotificationDeliveryStateEnum.FAILED) {
      const nextAttempt = params.attemptCount + 1;
      const steps = resolveNotificationDeliveryConfig(ctx.config).emailBackoffMs;
      const failedAt = new Date();
      await tx.outboxEvent.create({
        data: {
          event_type: NOTIFICATION_EVENT,
          payload: {
            schema_version: 1,
            kind: 'DELIVERY_RETRY',
            automatic: true,
            merchant_id: params.merchantId,
            notification_id: params.notificationId,
            delivery_id: params.deliveryId,
            expected_attempt: nextAttempt,
            provider_submission_id: buildProviderSubmissionId(params.notificationId, nextAttempt),
            occurred_at: failedAt.toISOString(),
          },
          correlation_id: params.correlationId,
          idempotency_key: buildDeliveryRetryOutboxKey({
            merchantId: params.merchantId,
            deliveryId: params.deliveryId,
            attempt: nextAttempt,
            automatic: true,
          }),
          status: OutboxStatusEnum.PENDING,
          // The last configured step repeats.
          scheduled_at: new Date(
            failedAt.getTime() + steps[Math.min(params.attemptCount, steps.length) - 1]
          ),
        },
      });
    }
    return next.state;
  });
}
