import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { maskIdentifier } from '../invitations/invitations.service';
import { SENSITIVE_IMPORT_AUDIT_FIELDS } from './imports.constants';
import type { ActorContext } from '../rbac/rbac.dto';
import { auditCorrelationReason } from '../audit/audit-correlation';
export function maskAuditData(data: Record<string, any>): Record<string, any> {
  const masked: Record<string, any> = {};
  for (const [key, val] of Object.entries(data)) {
    if (val === null || val === undefined) {
      masked[key] = val;
    } else if (typeof val === 'string' && SENSITIVE_IMPORT_AUDIT_FIELDS.has(key)) {
      masked[key] = maskIdentifier(val);
    } else if (typeof val === 'object' && !Array.isArray(val)) {
      masked[key] = maskAuditData(val);
    } else {
      masked[key] = val;
    }
  }
  return masked;
}

export function auditImport(
  tx: Prisma.TransactionClient,
  merchantId: string,
  actor: ActorContext | undefined,
  correlationId: string | undefined,
  clientIp: string | undefined,
  action: string,
  entity: 'branch' | 'import' | 'warehouse',
  id: string,
  value: Record<string, unknown>,
  before?: Record<string, unknown>
) {
  return tx.auditLog.create({
    data: {
      merchant_id: merchantId,
      user_id: actor?.userId || null,
      actor: actor?.role || (actor ? 'OWNER' : 'SYSTEM'),
      action,
      entity_type: entity,
      entity_id: id,
      reason: auditCorrelationReason(correlationId),
      ip_address: clientIp
        ? createHash('sha256').update(clientIp).digest('hex').substring(0, 16)
        : null,
      new_value: maskAuditData(value),
      ...(before && { old_value: maskAuditData(before) }),
    },
  });
}
