import { createHash } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';

export type IntegrityFailureReason = 'OBJECT_MISSING' | 'SIZE_MISMATCH' | 'CHECKSUM_MISMATCH';

export type IntegrityVerdict =
  | { ok: true }
  | {
      ok: false;
      reason: IntegrityFailureReason;
      observed_sha256: string | null;
      observed_size_bytes: number | null;
    };

/**
 * D11: the stored object must still be the exact bytes recorded at upload. Missing bytes, another
 * length or another SHA-256 all fail; the record itself is DB-immutable (D8), so it is the truth.
 */
export function verifyIntegrity(
  bytes: Buffer | null,
  expected: { sha256: string; size_bytes: number }
): IntegrityVerdict {
  if (!bytes) {
    return {
      ok: false,
      reason: 'OBJECT_MISSING',
      observed_sha256: null,
      observed_size_bytes: null,
    };
  }
  const observed = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== expected.size_bytes) {
    return {
      ok: false,
      reason: 'SIZE_MISMATCH',
      observed_sha256: observed,
      observed_size_bytes: bytes.length,
    };
  }
  if (observed !== expected.sha256.toLowerCase()) {
    return {
      ok: false,
      reason: 'CHECKSUM_MISMATCH',
      observed_sha256: observed,
      observed_size_bytes: bytes.length,
    };
  }
  return { ok: true };
}

/** RFC 5987 attr-char: everything else in the UTF-8 name is percent-encoded byte by byte. */
const ATTR_CHAR = /[A-Za-z0-9!#$&+.^_`|~-]/;

/**
 * D12: RFC 6266 attachment with an ASCII fallback (diacritics dropped, anything else `_`) and the
 * exact stored name as RFC 8187 UTF-8. Never throws: it encodes bytes, not code points.
 */
export function contentDisposition(fileName: string): string {
  const ascii = fileName
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\x20-\x7e]|["\\]/g, '_');
  let encoded = '';
  for (const byte of Buffer.from(fileName, 'utf8')) {
    const ch = String.fromCharCode(byte);
    encoded +=
      byte < 0x80 && ATTR_CHAR.test(ch)
        ? ch
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** RFC 9530 Repr-Digest value for a hex SHA-256. */
export function reprDigest(sha256Hex: string): string {
  return `sha-256=:${Buffer.from(sha256Hex, 'hex').toString('base64')}:`;
}

export function integrityFailed(): CanonicalApiException {
  return new CanonicalApiException(
    HttpStatus.INTERNAL_SERVER_ERROR,
    'RAW_IMPORT_INTEGRITY_FAILED',
    'Tệp nguồn đã lưu không còn khớp với mã kiểm tra, không thể tải xuống',
    false
  );
}

export function storageUnavailable(): CanonicalApiException {
  return new CanonicalApiException(
    HttpStatus.SERVICE_UNAVAILABLE,
    'STORAGE_UNAVAILABLE',
    'Không thể đọc tệp lúc này, vui lòng thử lại',
    true
  );
}

/** S3 says the key does not exist (or the SDK got no body): the evidence is gone, not busy. */
export function isMissingObject(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const { name, $metadata } = err as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return (
    name === 'NoSuchKey' ||
    name === 'NotFound' ||
    name === 'EmptyObject' ||
    $metadata?.httpStatusCode === 404
  );
}
