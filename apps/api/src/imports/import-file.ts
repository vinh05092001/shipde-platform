import { createHash } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import type { AppConfig } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
export const MALWARE_SCANNER = { scanner: 'shipde-signature-scan', scanner_version: '1' } as const;
export type MalwareScanRecord = typeof MALWARE_SCANNER & { verdict: 'CLEAN' };

export function checkFile(
  config: AppConfig,
  fileBuffer: Buffer,
  fileName: string,
  mimeType: string
): { hash: string; scan: MalwareScanRecord } {
  // 1. File size verification from config (fail closed)
  const maxSizeBytes = config.MAX_IMPORT_FILE_SIZE_BYTES || 10 * 1024 * 1024;
  if (fileBuffer.length > maxSizeBytes) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'FILE_TOO_LARGE',
      `Dung lượng tệp tin (${fileBuffer.length} bytes) vượt quá giới hạn tối đa cho phép (${maxSizeBytes} bytes)`,
      false,
      undefined,
      [
        {
          field: 'file_size',
          code: 'FILE_TOO_LARGE',
          message: `Tối đa ${maxSizeBytes} bytes`,
        },
      ]
    );
  }

  const allowedMimeTypes = config.ALLOWED_IMPORT_MIME_TYPES || ['text/csv', 'text/plain'];
  const cleanMime = mimeType ? mimeType.toLowerCase().split(';')[0].trim() : '';
  const allowedMimeSet = new Set(
    allowedMimeTypes
      .map((m) => String(m).toLowerCase().split(';')[0].trim())
      .filter((m) => m.length > 0)
  );
  const hasValidMime = cleanMime.length > 0 && allowedMimeSet.has(cleanMime);
  const lowerName = fileName.toLowerCase();
  const isCsvExtension = lowerName.endsWith('.csv');

  const isMimeCompatible = ['text/csv', 'application/csv', 'text/plain'].includes(cleanMime);

  if (!isCsvExtension || !hasValidMime || !isMimeCompatible) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'INVALID_FILE_TYPE',
      `Định dạng tệp tin (${fileName}, MIME: ${mimeType}) không được hỗ trợ hoặc không tương thích cấu hình`,
      false,
      undefined,
      [
        {
          field: 'mime_type',
          code: 'INVALID_FILE_TYPE',
          message: `Cho phép: ${allowedMimeTypes.join(', ')} với đuôi tệp tương ứng (.csv)`,
        },
      ]
    );
  }

  // Fail closed: staging requires a successful scanner verdict (COM-04-01/02).
  if (!config.MALWARE_SCANNER_ENABLED) {
    throw new CanonicalApiException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'MALWARE_SCANNER_UNAVAILABLE',
      'Không thể kiểm tra mã độc cho tệp tin lúc này. Vui lòng thử lại sau.',
      true
    );
  }
  const malwareResult = scanBufferForMalware(fileBuffer);
  if (!malwareResult.safe) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'MALWARE_DETECTED',
      `Phát hiện tệp tin nghi ngờ độc hại hoặc chứa mã nguy hiểm: ${malwareResult.reason}`,
      false,
      undefined,
      [
        {
          field: 'file',
          code: 'MALWARE_DETECTED',
          message: malwareResult.reason || 'Malware detected',
        },
      ]
    );
  }

  // 4. Calculate SHA-256 file checksum
  return {
    hash: createHash('sha256').update(fileBuffer).digest('hex'),
    scan: { verdict: 'CLEAN', ...MALWARE_SCANNER },
  };
}
export function scanBufferForMalware(buffer: Buffer): { safe: boolean; reason?: string } {
  if (!buffer || buffer.length === 0) {
    return { safe: false, reason: 'Empty buffer' };
  }

  // 1. Magic byte checks for executables:
  // Windows PE (MZ)
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) {
    return { safe: false, reason: 'Detected Windows PE/EXE executable signature' };
  }
  // Linux ELF (\x7fELF)
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x7f &&
    buffer[1] === 0x45 &&
    buffer[2] === 0x4c &&
    buffer[3] === 0x46
  ) {
    return { safe: false, reason: 'Detected Linux ELF executable signature' };
  }
  // Mach-O (0xFEEDFACE, 0xFEEDFACF, 0xCEFAEDFE, 0xCFFAEDFE)
  if (buffer.length >= 4) {
    const u32 = buffer.readUInt32BE(0);
    if (u32 === 0xfeedface || u32 === 0xfeedfacf || u32 === 0xcefaedfe || u32 === 0xcffaedfe) {
      return { safe: false, reason: 'Detected Mach-O executable signature' };
    }
  }

  // 2. Check for EICAR standard antivirus test file
  const bufferString = buffer.toString('utf8');
  if (bufferString.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) {
    return { safe: false, reason: 'Detected EICAR antivirus test signature' };
  }

  // 3. Check for script injection, dangerous macros, or command execution payloads
  const lower = bufferString.toLowerCase();
  if (
    lower.includes('<script') ||
    lower.includes('javascript:') ||
    lower.includes('=cmd|') ||
    lower.includes('=powershell|') ||
    lower.includes('=dde(')
  ) {
    return { safe: false, reason: 'Detected potentially malicious script or formula injection' };
  }

  return { safe: true };
}
