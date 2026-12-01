import { NotificationChannelDelivery, NotificationDeliveryStateEnum, Prisma } from '@prisma/client';
import { RedeliverNotificationDeliveryRequest } from '@shipde/contracts';

const RESULTING_STATES: Record<
  RedeliverNotificationDeliveryRequest['resolution'],
  NotificationDeliveryStateEnum[]
> = {
  MARK_SENT: [NotificationDeliveryStateEnum.SENT],
  RELEASE_FOR_RETRY: [
    NotificationDeliveryStateEnum.PENDING,
    NotificationDeliveryStateEnum.IN_FLIGHT,
  ],
};

/**
 * D5: whether a request with a new idempotency key repeats the resolution that produced this row.
 * The row's state is not proof: a worker can reach the same state, and a later release can too. A stored
 * receipt must show that this resolution produced the row's current attempt and submission. The request
 * must also match that receipt. A release may instead carry the row's current values.
 */
export async function isRecordedRepeat(
  tx: Prisma.TransactionClient,
  merchantId: string,
  delivery: NotificationChannelDelivery,
  body: RedeliverNotificationDeliveryRequest,
  requestFingerprint: string
): Promise<boolean> {
  const resultingStates = RESULTING_STATES[body.resolution];
  if (!resultingStates.includes(delivery.state) || !delivery.provider_submission_id) return false;

  const carriesCurrentValues =
    body.resolution === 'RELEASE_FOR_RETRY' &&
    body.expected_attempt === delivery.attempts &&
    body.expected_provider_submission_id === delivery.provider_submission_id;

  const receipt = await tx.notificationRedeliverIdempotency.findFirst({
    where: {
      merchant_id: merchantId,
      delivery_id: delivery.id,
      ...(carriesCurrentValues ? {} : { request_fingerprint: requestFingerprint }),
      AND: [
        { response_snapshot: { path: ['attempts'], equals: delivery.attempts } },
        {
          response_snapshot: {
            path: ['provider_submission_id'],
            equals: delivery.provider_submission_id,
          },
        },
      ],
      OR: resultingStates.map((state) => ({
        response_snapshot: { path: ['state'], equals: state },
      })),
    },
    select: { id: true },
  });
  return receipt !== null;
}
