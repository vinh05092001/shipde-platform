import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CanonicalApiException } from '../auth/auth.service';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVALID_BASE64_CHAR = /[^A-Za-z0-9+/]/;
const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

/** Canonical error body plus the request correlation ID required by the OpenAPI `ErrorResponse`. */
@Catch(CanonicalApiException, UnauthorizedException, ForbiddenException)
export class ImportsExceptionFilter implements ExceptionFilter {
  catch(
    exception: CanonicalApiException | UnauthorizedException | ForbiddenException,
    host: ArgumentsHost
  ) {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const correlationId = http.getRequest<Request & { correlationId?: string }>()?.correlationId;
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      response.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    response.status(exception.getStatus()).json({
      ...(exception.getResponse() as object),
      meta: { correlation_id: correlationId ?? '' },
    });
  }
}

/** A non-UUID import ID can never exist for this tenant: answer 404 before reaching Prisma. */
export function assertImportId(id: string): void {
  if (!UUID_RE.test(id)) {
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'IMPORT_NOT_FOUND',
      'Không tìm thấy bản ghi nhập khẩu trong cửa hàng này',
      false
    );
  }
}

export function assertIdempotencyKey(key: string | undefined): void {
  if (key !== undefined && (key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LENGTH)) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Idempotency-Key không hợp lệ',
      false,
      undefined,
      [{ field: 'Idempotency-Key', code: 'INVALID_LENGTH', message: 'Từ 1 đến 255 ký tự' }]
    );
  }
}

/** Strict base64 decode: `Buffer.from` silently skips invalid characters. */
export function decodeBase64(value: string): Buffer {
  const compact = value.replace(/\s+/g, '');
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0;
  if (
    compact.length % 4 !== 0 ||
    INVALID_BASE64_CHAR.test(compact.slice(0, compact.length - padding))
  ) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'INVALID_BASE64',
      'Dữ liệu file_base64 không phải là chuỗi base64 hợp lệ',
      false
    );
  }
  return Buffer.from(compact, 'base64');
}
