import { Prisma, type ShipmentCreateCommand } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

export function conflict(
  code: string,
  message: string,
  next_action: string,
  extra?: object
): never {
  throw new CanonicalApiException(409, code, message, false, next_action, undefined, undefined, {
    ...extra,
  });
}

export const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/**
 * Audit holds ids, attempt, status and codes only; no parcel content or waybill text. The
 * correlation id is kept only when it is a UUID, never client free text.
 */
export function auditCommand(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  user_id: string | null,
  action: string,
  command: ShipmentCreateCommand,
  cid: string,
  facts: object
) {
  return tx.auditLog.create({
    data: {
      merchant_id,
      user_id,
      actor: user_id ?? 'system',
      action,
      entity_type: 'ShipmentCreateCommand',
      entity_id: command.id,
      new_value: {
        draft_id: command.draft_id,
        attempt: command.attempt,
        ...(isUuid(cid) && { correlation_id: cid.toLowerCase() }),
        ...facts,
      } as Prisma.InputJsonObject,
    },
  });
}
