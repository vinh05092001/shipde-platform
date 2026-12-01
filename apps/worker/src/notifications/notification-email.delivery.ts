import { NotificationChannelEnum, NotificationDeliveryStateEnum } from '@prisma/client';
import {
  NOTIFICATION_MATRIX_RULES,
  NotificationDeliveryRetryEnvelope,
  NotificationEventType,
  buildProviderSubmissionId,
  maskNotificationEmail,
} from '@shipde/contracts';
import { resolveNotificationDeliveryConfig } from '@shipde/config';
import { recordAudit } from './notification.audit';
import { EmailContext, executeClaimedEmailAttempt } from './notification-email.attempt';
import { deadLetterUnsentRetry, retryRowWhere } from './notification-email.retry';

/**
 * D3/D5 email delivery state machine:
 * - Missing/unverified email -> SKIPPED_NO_VERIFIED_EMAIL
 * - Stores provider_submission_id BEFORE provider call
 * - Timeout or missing message id -> UNKNOWN (NEVER auto-retried)
 * - Only FAILED retries automatically, after the configured backoff, up to maxAttempts -> DEAD_LETTER
 */
export async function dispatchEmailForNotification(
  ctx: EmailContext,
  params: {
    merchantId: string;
    notificationId: string;
    eventType: NotificationEventType;
    isProtected: boolean;
    recipientUserId: string;
    recipientEmail: string | null;
    recipientEmailVerifiedAt: Date | null;
    subject: string;
    body: string;
    correlationId: string;
    now: Date;
  }
): Promise<NotificationDeliveryStateEnum> {
  const deliveryCfg = resolveNotificationDeliveryConfig(ctx.config);

  // Check existing row to prevent duplicate send on replay or UNKNOWN rows
  let delivery = await ctx.prisma.notificationChannelDelivery.findUnique({
    where: {
      notification_id_channel: {
        notification_id: params.notificationId,
        channel: NotificationChannelEnum.EMAIL,
      },
    },
  });

  if (
    delivery &&
    (delivery.state === NotificationDeliveryStateEnum.SENT ||
      delivery.state === NotificationDeliveryStateEnum.UNKNOWN ||
      delivery.state === NotificationDeliveryStateEnum.FAILED ||
      delivery.state === NotificationDeliveryStateEnum.DEAD_LETTER ||
      delivery.state === NotificationDeliveryStateEnum.IN_FLIGHT)
  ) {
    return delivery.state;
  }

  // D3: Missing or unverified email -> truthful SKIPPED_NO_VERIFIED_EMAIL
  if (!params.recipientEmail || !params.recipientEmailVerifiedAt) {
    const skipped = await ctx.prisma.notificationChannelDelivery.upsert({
      where: {
        notification_id_channel: {
          notification_id: params.notificationId,
          channel: NotificationChannelEnum.EMAIL,
        },
      },
      create: {
        notification_id: params.notificationId,
        channel: NotificationChannelEnum.EMAIL,
        state: NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL,
        attempts: 0,
        last_error_code: 'NO_VERIFIED_EMAIL',
        correlation_id: params.correlationId,
      },
      update: {
        state: NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL,
        last_error_code: 'NO_VERIFIED_EMAIL',
        correlation_id: params.correlationId,
      },
    });
    if (params.isProtected) {
      await recordAudit(ctx.prisma, params.merchantId, {
        action: 'NOTIFICATION_PROTECTED_DISPATCHED',
        entityId: params.notificationId,
        newValue: {
          event_type: params.eventType,
          channel: 'email',
          outcome: skipped.state,
          recipient_email_masked: maskNotificationEmail(params.recipientEmail),
          correlation_id: params.correlationId,
        },
        reason: 'Protected email skipped: no verified email',
      });
    }
    return skipped.state;
  }

  // Ensure row exists in PENDING (handle concurrent P2002 safely)
  if (!delivery) {
    try {
      delivery = await ctx.prisma.notificationChannelDelivery.create({
        data: {
          notification_id: params.notificationId,
          channel: NotificationChannelEnum.EMAIL,
          state: NotificationDeliveryStateEnum.PENDING,
          attempts: 0,
          correlation_id: params.correlationId,
        },
      });
    } catch (err: any) {
      if (err?.code !== 'P2002') throw err;
      delivery = await ctx.prisma.notificationChannelDelivery.findUniqueOrThrow({
        where: {
          notification_id_channel: {
            notification_id: params.notificationId,
            channel: NotificationChannelEnum.EMAIL,
          },
        },
      });
    }
  }

  // Only the first attempt runs here. DELIVERY_RETRY outbox events own every later one (D5 backoff).
  const submissionId = buildProviderSubmissionId(params.notificationId, 1);
  // D5 P1 #2: Atomic CAS claim BEFORE calling provider (prevents concurrent double-send)
  const claimed = await ctx.prisma.notificationChannelDelivery.updateMany({
    where: { id: delivery.id, state: NotificationDeliveryStateEnum.PENDING, attempts: 0 },
    data: {
      state: NotificationDeliveryStateEnum.IN_FLIGHT,
      attempts: 1,
      provider_submission_id: submissionId,
      correlation_id: params.correlationId,
    },
  });
  if (claimed.count === 0) {
    // Already claimed, finalized, or waiting for its retry event; re-read without sending
    const latest = await ctx.prisma.notificationChannelDelivery.findUnique({
      where: { id: delivery.id },
    });
    return latest?.state ?? delivery.state;
  }

  const outcome = await executeClaimedEmailAttempt(ctx, {
    deliveryId: delivery.id,
    merchantId: params.merchantId,
    notificationId: params.notificationId,
    attemptCount: 1,
    submissionId,
    recipientEmail: params.recipientEmail,
    subject: params.subject,
    body: params.body,
    correlationId: params.correlationId,
    now: params.now,
    exhaustedOnFail: deliveryCfg.emailMaxAttempts <= 1,
  });
  if (outcome === null) {
    const latest = await ctx.prisma.notificationChannelDelivery.findUnique({
      where: { id: delivery.id },
    });
    return latest?.state ?? NotificationDeliveryStateEnum.UNKNOWN;
  }

  if (params.isProtected) {
    await recordAudit(ctx.prisma, params.merchantId, {
      action: 'NOTIFICATION_PROTECTED_DISPATCHED',
      entityId: params.notificationId,
      newValue: {
        event_type: params.eventType,
        channel: 'email',
        outcome,
        recipient_email_masked: maskNotificationEmail(params.recipientEmail),
        correlation_id: params.correlationId,
      },
      reason: 'Protected email delivery outcome recorded',
    });
  }

  return outcome;
}

/**
 * D5: Executes one DELIVERY_RETRY outbox job with at most ONE provider call. It is either:
 * - an operator RELEASE_FOR_RETRY of a reserved PENDING row (works even at the attempt cap), or
 * - the automatic retry of a FAILED row, which the dispatcher holds until its backoff has passed.
 * Returns null when there is no such row, or when the provider's result was not saved.
 */
export async function processDeliveryRetry(
  ctx: EmailContext,
  envelope: NotificationDeliveryRetryEnvelope,
  correlationId: string,
  now: Date = new Date()
): Promise<NotificationDeliveryStateEnum | null> {
  const delivery = await ctx.prisma.notificationChannelDelivery.findFirst({
    where: {
      id: envelope.delivery_id,
      notification_id: envelope.notification_id,
      channel: NotificationChannelEnum.EMAIL,
      notification: { merchant_id: envelope.merchant_id },
    },
    include: {
      notification: {
        include: {
          recipient: { select: { email: true, email_verified_at: true } },
        },
      },
    },
  });
  if (!delivery) return null;

  const claimWhere = retryRowWhere(envelope);
  const maxAttempts = resolveNotificationDeliveryConfig(ctx.config).emailMaxAttempts;
  // The cap may have been lowered while this retry waited.
  if (envelope.automatic && envelope.expected_attempt > maxAttempts) {
    const moved = await ctx.prisma.$transaction((tx) =>
      deadLetterUnsentRetry(tx, envelope, 'ATTEMPT_CAP_REACHED', correlationId)
    );
    return moved ? NotificationDeliveryStateEnum.DEAD_LETTER : delivery.state;
  }

  const recipientEmail = delivery.notification.recipient?.email;
  const verifiedAt = delivery.notification.recipient?.email_verified_at;
  if (!recipientEmail || !verifiedAt) {
    await ctx.prisma.notificationChannelDelivery.updateMany({
      where: claimWhere,
      data: {
        state: NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL,
        last_error_code: 'NO_VERIFIED_EMAIL',
        correlation_id: correlationId,
      },
    });
    return NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL;
  }

  // Atomic CAS claim: only the exact reserved or previous attempt matches
  const claimed = await ctx.prisma.notificationChannelDelivery.updateMany({
    where: claimWhere,
    data: {
      state: NotificationDeliveryStateEnum.IN_FLIGHT,
      attempts: envelope.expected_attempt,
      provider_submission_id: envelope.provider_submission_id,
      correlation_id: correlationId,
    },
  });
  if (claimed.count === 0) {
    // Already claimed, finalized, or superseded -> do NOT send again
    return delivery.state;
  }

  const outcome = await executeClaimedEmailAttempt(ctx, {
    deliveryId: delivery.id,
    merchantId: envelope.merchant_id,
    notificationId: delivery.notification_id,
    attemptCount: envelope.expected_attempt,
    submissionId: envelope.provider_submission_id,
    recipientEmail,
    subject: delivery.notification.title,
    body: delivery.notification.body,
    correlationId,
    now,
    // An operator release runs exactly 1 attempt: failure -> DEAD_LETTER
    exhaustedOnFail: !envelope.automatic || envelope.expected_attempt >= maxAttempts,
  });
  if (outcome === null) return null;
  const eventType = delivery.notification.event_type as NotificationEventType;
  if (NOTIFICATION_MATRIX_RULES[eventType]?.protectedSubscriptionKey) {
    await recordAudit(ctx.prisma, envelope.merchant_id, {
      action: 'NOTIFICATION_PROTECTED_DISPATCHED',
      entityId: delivery.notification_id,
      newValue: {
        event_type: eventType,
        channel: 'email',
        outcome,
        recipient_email_masked: maskNotificationEmail(recipientEmail),
        correlation_id: correlationId,
      },
      reason: 'Protected email retry outcome recorded',
    });
  }
  return outcome;
}
