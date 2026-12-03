import type { Prisma, User } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { maskIdentifier } from '../invitations/invitations.service';
import type { BulkActor } from './bulk-user.executor';

export function maskedContact(value: string | null) {
  return maskIdentifier(redactSensitiveData(maskIdentifier(value)) as string);
}

export function auditUserStatus(
  tx: Prisma.TransactionClient,
  actor: BulkActor,
  target: Pick<User, 'id' | 'status' | 'email' | 'phone'>,
  status: 'active' | 'suspended',
  clientIp: string
) {
  return tx.auditLog.create({
    data: {
      merchant_id: actor.merchantId,
      user_id: actor.userId,
      action: status === 'active' ? 'USER_ACTIVATED' : 'USER_SUSPENDED',
      entity_type: 'User',
      entity_id: target.id,
      ip_address: clientIp || '127.0.0.1',
      old_value: { status: target.status },
      new_value: {
        status,
        email: maskedContact(target.email),
        phone: maskedContact(target.phone),
        ...(status === 'suspended' ? { reason: '[REDACTED]' } : {}),
      },
    },
  });
}
