import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import {
  type UploadAttachmentDto,
  validateUploadAttachmentDto,
} from '../attachments/attachments.dto';

/** The only media type direct evidence accepts; the DB CHECK lists the same value. */
export const EVIDENCE_MIME_TYPE = 'image/png' as const;
export type EvidenceMimeType = typeof EVIDENCE_MIME_TYPE;

/** The client sends the media only: return, waybill, actor and time come from the server (D2). */
const BODY_KEYS = new Set(['file_name', 'mime_type', 'content_base64', 'checksum_sha256']);

export function returnNotFound(): CanonicalApiException {
  return new CanonicalApiException(404, 'RETURN_NOT_FOUND', 'Không tìm thấy hồ sơ hàng hoàn.');
}

function invalid(fields: CanonicalFieldError[]): CanonicalApiException {
  return new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu bằng chứng không hợp lệ.',
    false,
    undefined,
    fields
  );
}

/**
 * Builds the COM-06 upload command for one return from a closed body. Server-owned fields
 * (entity, retention, metadata, scope, time, waybill) are refused rather than ignored (D2).
 */
export function evidenceUpload(
  returnId: string,
  body: unknown,
  maxBytes: number
): { dto: UploadAttachmentDto; buffer: Buffer } {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw invalid([
      { field: 'body', code: 'INVALID_TYPE', message: 'Body phải là đối tượng JSON.' },
    ]);
  const input = body as Record<string, unknown>;
  const fields: CanonicalFieldError[] = Object.keys(input)
    .filter((key) => !BODY_KEYS.has(key))
    .map((field) => ({ field, code: 'UNKNOWN_FIELD', message: 'Trường không được hỗ trợ.' }));
  for (const field of BODY_KEYS) {
    const value = input[field];
    if (value !== undefined && typeof value !== 'string')
      fields.push({ field, code: 'INVALID_TYPE', message: 'Giá trị phải là chuỗi.' });
  }
  if (fields.length) throw invalid(fields);
  // Checked here so the shared validator never quotes a client-chosen media type back.
  const mime = input.mime_type;
  if (typeof mime === 'string' && mime.trim().toLowerCase() !== EVIDENCE_MIME_TYPE)
    throw new CanonicalApiException(
      400,
      'INVALID_FILE_TYPE',
      'Chỉ chấp nhận ảnh PNG gốc.',
      false,
      undefined,
      [{ field: 'mime_type', code: 'INVALID_MIME_TYPE', message: 'Chỉ chấp nhận image/png.' }]
    );
  const dto: UploadAttachmentDto = {
    file_name: input.file_name as string,
    mime_type: input.mime_type as string,
    content_base64: input.content_base64 as string,
    ...(input.checksum_sha256 !== undefined && {
      checksum_sha256: input.checksum_sha256 as string,
    }),
    entity_type: 'RETURN',
    entity_id: returnId,
  };
  const checked = validateUploadAttachmentDto(dto, maxBytes);
  if (!checked.valid || !checked.buffer)
    throw new CanonicalApiException(
      400,
      checked.errorCode ?? 'VALIDATION_ERROR',
      checked.message ?? 'Dữ liệu bằng chứng không hợp lệ.',
      false,
      undefined,
      checked.fields
    );
  return { dto, buffer: checked.buffer };
}
