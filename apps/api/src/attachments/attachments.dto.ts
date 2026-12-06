import { validateHeaderValue } from 'node:http';
import type { CanonicalFieldError } from '../auth/auth.service';
import { ATTACHMENT_DISALLOWED_EXTENSIONS } from '@shipde/config';
import { isUuid } from '../branches/branches.service';
import { scanPolyglotMalware } from './png-content';
import { checkEvidenceContent, evidenceMimeType, extensionMatches } from './evidence-formats';

export type UploadAttachmentEntityType = 'RETURN' | 'CLAIM' | 'STATEMENT' | 'DISCREPANCY';

/** Supported evidence parents on the shared image-upload route. */
export function normalizeUploadEntityType(raw: unknown): UploadAttachmentEntityType | undefined {
  if (typeof raw !== 'string') return undefined;
  const upper = raw.trim().toUpperCase();
  return upper === 'RETURN' || upper === 'CLAIM' || upper === 'STATEMENT' || upper === 'DISCREPANCY'
    ? upper
    : undefined;
}

export interface UploadAttachmentDto {
  file_name: string;
  mime_type: string;
  content_base64: string;
  checksum_sha256?: string;
  entity_type: string;
  entity_id: string;
  branch_id?: string;
  warehouse_id?: string;
  retention_days?: number;
  metadata?: Record<string, unknown>;
}

const SHA256_REGEX = /^[0-9a-f]{64}$/i;

/** Last path segment with every Unicode whitespace run as one plain space. */
function baseName(name: string): string {
  return name
    .replace(/^.*[\\/]/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** ASCII-only name (letters, digits, `.`, `-`, `_`, plain space): always a valid header value. */
export function sanitizeFileName(name: string): string {
  if (!name || typeof name !== 'string') return 'attachment';
  const base = baseName(name).replace(/[^\w.\- ]/g, '_');
  return base.trim().substring(0, 255) || 'attachment';
}

/**
 * RFC 6266 attachment header: an ASCII `filename` fallback plus an RFC 5987 `filename*`.
 * validateHeaderValue throws here, before any audit, rather than when the response is sent.
 */
export function contentDisposition(name: string): string {
  const fallback = sanitizeFileName(name);
  let encoded = encodeURIComponent(fallback);
  try {
    const display = baseName(name)
      .replace(/[\p{Cc}\p{Cf}]/gu, '_')
      .substring(0, 255);
    if (display) encoded = encodeURIComponent(display);
  } catch {
    // A lone surrogate cannot be UTF-8 encoded; the ASCII name stands in for it.
  }
  encoded = encoded.replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const header = `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
  validateHeaderValue('Content-Disposition', header);
  return header;
}

export function getFileExtension(name: string): string {
  const sanitized = sanitizeFileName(name);
  const dotIndex = sanitized.lastIndexOf('.');
  return dotIndex !== -1 ? sanitized.substring(dotIndex).toLowerCase() : '';
}

function rejected(errorCode: string, message: string, field: string, code: string, detail: string) {
  return { valid: false, errorCode, message, fields: [{ field, code, message: detail }] };
}

/** Routes of AttachmentsController.uploadAttachment, read by the bounded JSON upload parser. */
export const ATTACHMENT_UPLOAD_PATHS = ['/api/v1/attachments/upload', '/attachments/upload'];

/** JSON body limit that admits the base64 form of maxBytes plus the other fields. */
export function uploadBodyLimit(maxBytes: number) {
  return Math.ceil((maxBytes * 4) / 3) + 64 * 1024;
}

export function validateUploadAttachmentDto(
  body: any,
  maxSizeBytes: number
): {
  valid: boolean;
  buffer?: Buffer;
  errorCode?: string;
  message?: string;
  fields?: CanonicalFieldError[];
} {
  const fields: CanonicalFieldError[] = [];
  let extension = '';
  let mime: string | undefined;

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return rejected(
      'VALIDATION_ERROR',
      'Yêu cầu không hợp lệ: body phải là đối tượng JSON.',
      'body',
      'INVALID_TYPE',
      'Body must be an object'
    );
  }

  const entityType = normalizeUploadEntityType(body.entity_type);
  if (typeof body.file_name !== 'string' || body.file_name.trim().length === 0) {
    fields.push({ field: 'file_name', code: 'REQUIRED', message: 'Tên tệp không được để trống.' });
  } else if (body.file_name.length > 255) {
    fields.push({
      field: 'file_name',
      code: 'MAX_LENGTH',
      message: 'Tên tệp không được vượt quá 255 ký tự.',
    });
  } else {
    const ext = getFileExtension(body.file_name);
    extension = ext;
    if (ATTACHMENT_DISALLOWED_EXTENSIONS.has(ext)) {
      return rejected(
        'INVALID_FILE_TYPE',
        `Định dạng tệp ${ext} bị cấm vì lý do an toàn bảo mật.`,
        'file_name',
        'DISALLOWED_EXTENSION',
        `Extension ${ext} is disallowed.`
      );
    }
  }

  if (typeof body.mime_type !== 'string' || body.mime_type.trim().length === 0) {
    fields.push({
      field: 'mime_type',
      code: 'REQUIRED',
      message: 'MIME type không được để trống.',
    });
  } else {
    mime = evidenceMimeType(body.mime_type, entityType);
    if (!mime) {
      return rejected(
        'INVALID_FILE_TYPE',
        entityType === 'STATEMENT'
          ? 'Chỉ chấp nhận PNG, JPEG, WebP, CSV hoặc XLSX cho bảng kê.'
          : entityType === 'RETURN'
            ? 'Chỉ chấp nhận ảnh PNG, JPEG, WebP hoặc tệp PDF hợp lệ cho hàng hoàn.'
            : 'Chỉ chấp nhận ảnh PNG, JPEG hoặc WebP.',
        'mime_type',
        'INVALID_MIME_TYPE',
        'MIME type is not allowed for this attachment.'
      );
    }
    if (!extensionMatches(mime, extension)) {
      return rejected(
        'INVALID_FILE_TYPE',
        `Phần mở rộng ${extension} không khớp với loại tệp '${mime}'.`,
        'file_name',
        'EXTENSION_MISMATCH',
        `Extension ${extension} does not match '${mime}'.`
      );
    }
  }

  if (typeof body.content_base64 !== 'string' || body.content_base64.trim().length === 0) {
    return rejected(
      'EMPTY_FILE',
      'Nội dung tệp rỗng hoặc không được truyền đúng định dạng base64.',
      'content_base64',
      'EMPTY_CONTENT',
      'File content cannot be empty.'
    );
  }

  let buffer: Buffer;
  try {
    const cleanBase64 = body.content_base64.replace(/^data:[^;]+;base64,/, '');
    buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0) {
      return rejected(
        'EMPTY_FILE',
        'Nội dung tệp rỗng (0 bytes).',
        'content_base64',
        'EMPTY_BUFFER',
        'Decoded buffer has 0 bytes.'
      );
    }
  } catch {
    return rejected(
      'VALIDATION_ERROR',
      'Không thể giải mã nội dung base64 của tệp.',
      'content_base64',
      'INVALID_BASE64',
      'Invalid base64 encoding.'
    );
  }

  if (buffer.length > maxSizeBytes) {
    return rejected(
      'FILE_TOO_LARGE',
      `Dung lượng tệp (${buffer.length} bytes) vượt quá giới hạn cho phép (${maxSizeBytes} bytes).`,
      'content_base64',
      'MAX_SIZE_EXCEEDED',
      `File size exceeds ${maxSizeBytes} bytes limit.`
    );
  }

  const detection = scanPolyglotMalware(buffer);
  if (detection.isSuspicious) {
    return rejected(
      'INVALID_FILE_TYPE',
      'Nội dung tệp chứa mã độc hoặc tệp thực thi bị cấm.',
      'content_base64',
      'MALWARE_SIGNATURE_DETECTED',
      detection.reason || 'Dangerous executable or script signature detected.'
    );
  }

  // A missing media type was recorded above; only a known type has a content gate.
  const contentError = mime ? checkEvidenceContent(mime, buffer) : undefined;
  if (contentError) {
    return rejected(
      'INVALID_FILE_TYPE',
      `Nội dung tệp không hợp lệ đối với định dạng '${mime}'.`,
      'content_base64',
      contentError,
      `File content failed the '${mime}' content gate.`
    );
  }

  if (body.checksum_sha256 !== undefined && body.checksum_sha256 !== null) {
    if (
      typeof body.checksum_sha256 !== 'string' ||
      !SHA256_REGEX.test(body.checksum_sha256.trim())
    ) {
      fields.push({
        field: 'checksum_sha256',
        code: 'INVALID_HASH_FORMAT',
        message: 'Mã kiểm tra checksum_sha256 phải là chuỗi 64 ký tự hex.',
      });
    }
  }

  if (!entityType) {
    fields.push({
      field: 'entity_type',
      code: 'INVALID_ENTITY_TYPE',
      message: 'Chỉ chấp nhận bằng chứng hàng hoàn, khiếu nại, bảng kê hoặc phát hiện đối soát.',
    });
  }
  const entityId = typeof body.entity_id === 'string' ? body.entity_id.trim() : '';
  const uuidRequired = entityType !== undefined && entityType !== 'RETURN';
  if (!entityId || entityId.length > 255 || (uuidRequired && !isUuid(entityId))) {
    const messages = {
      RETURN: 'Cần mã hồ sơ hàng hoàn hợp lệ.',
      CLAIM: 'Cần mã hồ sơ khiếu nại hợp lệ (UUID).',
      STATEMENT: 'Cần mã bảng kê hợp lệ (UUID).',
      DISCREPANCY: 'Cần mã phát hiện đối soát hợp lệ (UUID).',
    };
    fields.push({
      field: 'entity_id',
      code: 'INVALID_ENTITY_ID',
      message: messages[entityType ?? 'RETURN'],
    });
  }
  for (const field of ['warehouse_id', 'branch_id']) {
    if (body[field] != null && typeof body[field] !== 'string') {
      fields.push({ field, code: 'INVALID_TYPE', message: 'Phạm vi phải là chuỗi.' });
    }
  }

  if (body.retention_days !== undefined && body.retention_days !== null) {
    const rDays = Number(body.retention_days);
    if (!Number.isSafeInteger(rDays) || rDays < 1 || rDays > 3650) {
      fields.push({
        field: 'retention_days',
        code: 'INVALID_RETENTION_RANGE',
        message: 'Thời gian lưu trữ (retention_days) phải là số nguyên từ 1 đến 3650 ngày.',
      });
    }
  }

  if (fields.length > 0) {
    return {
      valid: false,
      errorCode: 'VALIDATION_ERROR',
      message: 'Dữ liệu tải tệp không hợp lệ.',
      fields,
    };
  }

  return { valid: true, buffer };
}
