import { NotificationChannelEnum, NotificationDeliveryStateEnum, Prisma } from '@prisma/client';
import { NotificationDeliveryRetryEnvelope, buildProviderSubmissionId } from '@shipde/contracts';

/** The only row a retry event may act on, matched by exact state, attempt and submission. */
export function retryRowWhere(
  envelope: NotificationDeliveryRetryEnvelope
): Prisma.NotificationChannelDeliveryWhereInput {
  const row = { id: envelope.delivery_id, notification_id: envelope.notification_id };
  const previousAttempt = envelope.expected_attempt - 1;
  return envelope.automatic
    ? {
        ...row,
        state: NotificationDeliveryStateEnum.FAILED,
        attempts: previousAttempt,
        provider_submission_id: buildProviderSubmissionId(
          envelope.notification_id,
          previousAttempt
        ),
      }
    : {
        ...row,
        state: NotificationDeliveryStateEnum.PENDING,
        attempts: envelope.expected_attempt,
        provider_submission_id: envelope.provider_submission_id,
      };
}

/**
 * D5: moves the row of a retry that was never sent to DEAD_LETTER, where an operator can recover it.
 * It keeps the row's attempt and submission. Sent, in-flight, UNKNOWN and newer rows do not match.
 */
export async function deadLetterUnsentRetry(
  tx: Prisma.TransactionClient,
  envelope: NotificationDeliveryRetryEnvelope,
  errorCode: 'RETRY_JOB_EXHAUSTED' | 'ATTEMPT_CAP_REACHED',
  correlationId: string
): Promise<boolean> {
  const delivery = await tx.notificationChannelDelivery.findFirst({
    where: {
      id: envelope.delivery_id,
      channel: NotificationChannelEnum.EMAIL,
      notification: { id: envelope.notification_id, merchant_id: envelope.merchant_id },
    },
  });
  if (!delivery) return false;
  const moved = await tx.notificationChannelDelivery.updateMany({
    where: retryRowWhere(envelope),
    data: { state: NotificationDeliveryStateEnum.DEAD_LETTER, last_error_code: errorCode },
  });
  if (moved.count === 0) return false;
  await tx.auditLog.create({
    data: {
      merchant_id: envelope.merchant_id,
      user_id: null,
      actor: 'system',
      action: 'NOTIFICATION_EMAIL_DEAD_LETTERED',
      entity_type: 'Notification',
      entity_id: envelope.notification_id,
      new_value: {
        delivery_id: envelope.delivery_id,
        channel: 'email',
        attempts: delivery.attempts,
        provider_submission_id: delivery.provider_submission_id,
        previous_error_code: delivery.last_error_code,
        last_error_code: errorCode,
        correlation_id: correlationId,
      },
      reason: 'Email retry was not sent and cannot run; moved to DEAD_LETTER for operator recovery',
    },
  });
  return true;
}
