import { createHash } from 'node:crypto';
import type { Attachment, Prisma } from '@prisma/client';
import type { ActorContext } from '../rbac/rbac.dto';
import { maskIdentifier } from '../invitations/invitations.service';
import { auditCorrelationId, auditCorrelationReason } from '../audit/audit-correlation';
const sensitiveKey =
  /phone|email|secret|token|password|passphrase|credential|api_key|auth|file_?name|storage_key|^(file_path|filepath)$/i;

function maskAttachmentAuditValue(field: string, val: unknown): unknown {
  if (typeof val === 'string' && sensitiveKey.test(field)) return maskIdentifier(val);
  if (typeof val === 'string') {
    return constrainAuditFreeText(val);
  }
  if (Array.isArray(val)) {
    return val.map((item) =>
      typeof item === 'object' && item !== null
        ? maskAttachmentAuditObject(item as Record<string, unknown>)
        : typeof item === 'string'
          ? constrainAuditFreeText(item)
          : item
    );
  }
  if (val !== null && typeof val === 'object') {
    return maskAttachmentAuditObject(val as Record<string, unknown>);
  }
  return val;
}

export function maskAttachmentAuditObject(obj: Record<string, unknown>): Record<string, unknown> {
  if (!obj || typeof obj !== 'object') return obj;
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    result[k] = maskAttachmentAuditValue(k, v);
  }
  return result;
}

const AUDIT_EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const AUDIT_PHONE_CANDIDATE_RE = /\+?[\d\s().-]{8,16}/g;
const AUDIT_SECRET_RE =
  /(?:password|passwd|secret|token|api[_-]?key|bearer|credential|auth)[\s:=]+[^\s,;&]+/gi;

function constrainAuditFreeText(text: unknown, maxLength = 500): string {
  if (typeof text !== 'string') return '';
  let out = text
    .replace(AUDIT_EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(AUDIT_PHONE_CANDIDATE_RE, (match) =>
      match.replace(/\D/g, '').length >= 8 ? '[REDACTED_PHONE]' : match
    )
    .replace(AUDIT_SECRET_RE, '[REDACTED_SECRET]');
  out = out.replace(/[^\x20-\x7E\u00A0-\uFFFF]/g, '');
  if (out.length > maxLength) {
    out = `${out.slice(0, maxLength - 1)}…`;
  }
  return out;
}

export function writeAttachmentAudit(
  tx: Prisma.TransactionClient,
  actor: ActorContext,
  created: Attachment,
  ipAddress: string,
  correlationId: string,
  action:
    | 'ATTACHMENT_UPLOADED'
    | 'ATTACHMENT_ACCESSED'
    | 'ATTACHMENT_DELETE_CONFIRMED'
    | 'ATTACHMENT_QUARANTINED'
    | 'ATTACHMENT_DELETED' = 'ATTACHMENT_UPLOADED'
) {
  return tx.auditLog.create({
    data: {
      merchant_id: actor.merchantId,
      user_id: actor.userId,
      actor: actor.userId,
      action,
      entity_type: 'ATTACHMENT',
      entity_id: created.id,

      new_value:
        action === 'ATTACHMENT_DELETE_CONFIRMED' ||
        action === 'ATTACHMENT_DELETED' ||
        action === 'ATTACHMENT_QUARANTINED'
          ? { cause: 'USER_CONFIRMED', correlation_id: auditCorrelationId(correlationId) }
          : (maskAttachmentAuditObject({
              file_size: Number(created.file_size),
              mime_type: created.mime_type,
              checksum_sha256: created.checksum_sha256,
              entity_type: created.entity_type,
              warehouse_id: created.warehouse_id,
              branch_id: created.branch_id,
              retention_days: created.retention_days,
              correlation_id: auditCorrelationId(correlationId),
            }) as Prisma.InputJsonValue),
      ip_address: createHash('sha256')
        .update(ipAddress || '127.0.0.1')
        .digest('hex')
        .slice(0, 16),
      reason:
        auditCorrelationReason(correlationId) ??
        `${action} ${created.id} (${Number(created.file_size)} bytes)`,
    },
  });
}
