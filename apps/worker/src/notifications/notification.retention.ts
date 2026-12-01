import {
  NotificationChannelEnum,
  NotificationDeliveryStateEnum,
  NotificationStatusEnum,
} from '@prisma/client';
import { normalizeCorrelationId } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { recordAudit } from './notification.audit';

/** Email states that still need the worker or an operator, so retention must keep the notice. */
const UNFINISHED_EMAIL_STATES = [
  NotificationDeliveryStateEnum.PENDING,
  NotificationDeliveryStateEnum.IN_FLIGHT,
  NotificationDeliveryStateEnum.FAILED,
  NotificationDeliveryStateEnum.UNKNOWN,
  NotificationDeliveryStateEnum.DEAD_LETTER,
];

/** Keeps one purge delete below PostgreSQL's bind-parameter limit. */
const PURGE_IDS_PER_DELETE = 1000;

/**
 * D6 Retention cleanup: batched per single tenant (strict tenant isolation),
 * deletes expired notifications + channel deliveries while preserving immutable AuditLog.
 * Notices stored with retain_until_resolved must also be RESOLVED, and an unfinished email keeps
 * any notice. Nothing calls this automatically.
 */
export async function purgeExpiredForTenant(
  prisma: PrismaService,
  merchantId: string,
  asOf: Date,
  correlationId: string
): Promise<{ deletedCount: number }> {
  // One transaction: rows are never deleted without their audit entry.
  return prisma.$transaction(async (tx) => {
    // Lock first, then check: adding a delivery locks its notice through the foreign key, so each
    // delete below sees any email row that was being added. Delete only the locked ids: a notice
    // committed after this statement isn't locked and waits for a later purge.
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "notifications"
      WHERE "merchant_id" = ${merchantId}::uuid AND "retention_until" <= ${asOf}
      ORDER BY "id" FOR UPDATE`;
    let deletedCount = 0;
    for (let i = 0; i < locked.length; i += PURGE_IDS_PER_DELETE) {
      const res = await tx.notification.deleteMany({
        where: {
          id: { in: locked.slice(i, i + PURGE_IDS_PER_DELETE).map((row) => row.id) },
          merchant_id: merchantId,
          retention_until: { lte: asOf },
          OR: [{ retain_until_resolved: false }, { status: NotificationStatusEnum.RESOLVED }],
          deliveries: {
            none: {
              channel: NotificationChannelEnum.EMAIL,
              state: { in: UNFINISHED_EMAIL_STATES },
            },
          },
        },
      });
      deletedCount += res.count;
    }
    if (deletedCount > 0) {
      await recordAudit(tx, merchantId, {
        action: 'NOTIFICATION_RETENTION_PURGED',
        entityId: merchantId,
        newValue: {
          deleted_count: deletedCount,
          as_of: asOf.toISOString(),
          correlation_id: normalizeCorrelationId(correlationId),
        },
        reason: 'Tenant-scoped notification retention cleanup',
      });
    }
    return { deletedCount };
  });
}
