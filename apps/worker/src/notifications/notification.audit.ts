import { Prisma } from '@prisma/client';

export async function recordAudit(
  db: Prisma.TransactionClient,
  merchantId: string,
  entry: {
    action: string;
    entityId: string;
    newValue: Record<string, unknown>;
    reason: string;
  }
): Promise<void> {
  await db.auditLog.create({
    data: {
      merchant_id: merchantId,
      user_id: null,
      actor: 'system',
      action: entry.action,
      entity_type: 'Notification',
      entity_id: entry.entityId,
      new_value: entry.newValue as any,
      reason: entry.reason,
    },
  });
}
