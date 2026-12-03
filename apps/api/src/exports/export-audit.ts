import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { ExportAuditEvent } from '@shipde/contracts';
import type { ActorContext } from '../rbac/rbac.dto';
import { sanitizeMetadataFilters } from './export-filters';
import { auditCorrelationReason } from '../audit/audit-correlation';

export function exportAudit(
  actor: ActorContext,
  action: ExportAuditEvent,
  jobId: string,
  clientIp: string,
  correlationId: string,
  details: {
    resource: string;
    format: string;
    filters?: Record<string, unknown>;
    [key: string]: unknown;
  }
) {
  return {
    merchant_id: actor.merchantId,
    user_id: actor.userId,
    actor: actor.role || actor.userId || null,
    action,
    entity_type: 'export_job',
    entity_id: jobId,
    old_value: Prisma.JsonNull,
    new_value: {
      job_id: jobId,
      ...details,
      filters: sanitizeMetadataFilters(details.filters, false),
    } as Prisma.InputJsonObject,
    reason: auditCorrelationReason(correlationId),
    ip_address: createHash('sha256')
      .update(clientIp || '127.0.0.1')
      .digest('hex'),
  };
}
