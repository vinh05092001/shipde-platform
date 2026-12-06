import type { Attachment } from '@prisma/client';
import type { FormattedAttachment } from '@shipde/contracts';
import type { Response } from 'express';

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

/** Shared hardened binary response headers for audited attachment downloads. */
export function writeAttachmentDownloadResponse(
  res: Response,
  payload: { attachment: FormattedAttachment; bytes: Buffer; disposition: string },
  correlationId: string
): void {
  res.set({
    'Content-Type': payload.attachment.mime_type,
    'Content-Length': String(payload.bytes.length),
    'Content-Disposition': payload.disposition,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Checksum-Sha256': payload.attachment.checksum_sha256,
    'x-correlation-id': correlationId,
  });
  res.status(200).end(payload.bytes);
}
