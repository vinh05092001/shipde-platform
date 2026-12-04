import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUuid } from './support.query';

/**
 * Missing and foreign tickets look alike (AC-SUP-05). The denial is audited outside the rolled-back
 * transaction, so the record survives; a foreign row is never read to classify it.
 */
export async function supportNotFound(
  db: PrismaService,
  actor: ActorContext,
  id: string,
  correlationId: string,
  action: string
): Promise<never> {
  await db.auditLog.create({
    data: {
      merchant_id: actor.merchantId,
      user_id: actor.userId,
      actor: actor.userId,
      action,
      entity_type: 'SupportRequest',
      entity_id: isUuid(id) ? id : 'invalid-id',
      new_value: { correlation_id: correlationId },
    },
  });
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy yêu cầu hỗ trợ');
}
