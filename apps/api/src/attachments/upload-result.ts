import type { Attachment } from '@prisma/client';
import type { FormattedAttachment } from '@shipde/contracts';
export function formatAttachment(att: Attachment): FormattedAttachment {
  return {
    id: att.id,
    merchant_id: att.merchant_id,
    file_name: att.file_name,
    file_size: Number(att.file_size),
    mime_type: att.mime_type,
    checksum_sha256: att.checksum_sha256,
    storage_key: att.storage_key,
    entity_type: att.entity_type,
    entity_id: att.entity_id ?? null,
    branch_id: att.branch_id ?? null,
    warehouse_id: att.warehouse_id ?? null,
    uploaded_by: att.uploaded_by,
    status: att.status,
    retention_days: att.retention_days ?? null,
    expires_at: att.expires_at?.toISOString() ?? null,
    metadata: (att.metadata as Record<string, unknown>) ?? null,
    created_at: att.created_at.toISOString(),
    updated_at: att.updated_at.toISOString(),
  };
}
