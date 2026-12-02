import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';

export const RAW_SOURCE_TYPES = ['CARRIER_STATEMENT', 'BANK_STATEMENT'] as const;
export type RawSourceType = (typeof RAW_SOURCE_TYPES)[number];

/** D4: the stored content type comes from the extension, never from the client. */
const CONTENT_TYPES: Record<string, string> = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalid(field: string, code: string, message: string, top = 'VALIDATION_ERROR') {
  return new CanonicalApiException(HttpStatus.BAD_REQUEST, top, message, false, undefined, [
    { field, code, message },
  ]);
}

/** D5: final path segment only, no control or reserved characters, collapsed spaces, ≤255. */
export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  return base
    .normalize('NFC')
    .replace(/[\p{Cc}<>:"|?*]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 255);
}

/** D9: audit rows keep the name's shape but not account, phone or e-mail values. */
export function maskFileName(name: string): string {
  return name.replace(/[^\s@]+@[^\s@]+/g, '***').replace(/\d{4,}/g, '****');
}

export type UploadInput = { sourceType: RawSourceType; fileName: string; contentType: string };

export function uploadInput(
  query: Record<string, unknown>,
  body: unknown
): UploadInput & {
  bytes: Buffer;
} {
  if (!Buffer.isBuffer(body)) {
    throw new CanonicalApiException(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
      'UNSUPPORTED_MEDIA_TYPE',
      'Tệp phải được gửi dưới dạng application/octet-stream'
    );
  }
  const sourceType = query.source_type;
  if (
    typeof sourceType !== 'string' ||
    !(RAW_SOURCE_TYPES as readonly string[]).includes(sourceType)
  ) {
    throw invalid('source_type', 'INVALID_ENUM', `Cho phép: ${RAW_SOURCE_TYPES.join(', ')}`);
  }
  const fileName = typeof query.file_name === 'string' ? sanitizeFileName(query.file_name) : '';
  if (!fileName) throw invalid('file_name', 'REQUIRED', 'Tên tệp hợp lệ là bắt buộc');
  const extension = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  const contentType = CONTENT_TYPES[extension];
  if (!contentType) {
    throw invalid(
      'file_name',
      'INVALID_FILE_TYPE',
      'Chỉ chấp nhận tệp .csv hoặc .xlsx',
      'INVALID_FILE_TYPE'
    );
  }
  if (body.length === 0) throw invalid('file', 'EMPTY_FILE', 'Tệp không có nội dung', 'EMPTY_FILE');
  if (extension === 'xlsx' && !body.subarray(0, 4).equals(ZIP_SIGNATURE)) {
    throw invalid(
      'file',
      'INVALID_FILE_TYPE',
      'Nội dung không phải tệp .xlsx',
      'INVALID_FILE_TYPE'
    );
  }
  return { sourceType: sourceType as RawSourceType, fileName, contentType, bytes: body };
}

function boundedInt(value: unknown, field: string, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw invalid(field, 'OUT_OF_RANGE', `Giá trị từ ${min} đến ${max}`);
  }
  return n;
}

export function listInput(query: Record<string, unknown>) {
  const type = query.source_type;
  if (type !== undefined && !(RAW_SOURCE_TYPES as readonly unknown[]).includes(type)) {
    throw invalid('source_type', 'INVALID_ENUM', `Cho phép: ${RAW_SOURCE_TYPES.join(', ')}`);
  }
  return {
    sourceType: type as RawSourceType | undefined,
    limit: boundedInt(query.limit, 'limit', 25, 1, 100),
    offset: boundedInt(query.offset, 'offset', 0, 0, 10_000),
  };
}

export function notFound(): CanonicalApiException {
  return new CanonicalApiException(
    HttpStatus.NOT_FOUND,
    'RAW_IMPORT_NOT_FOUND',
    'Không tìm thấy tệp nguồn trong cửa hàng này'
  );
}

/** A non-UUID ID can never exist for this tenant: same 404 as a foreign ID. */
export function assertRawImportId(id: string): void {
  if (!UUID_RE.test(id)) throw notFound();
}
