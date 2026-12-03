import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';

/** True only for the repo's canonical body: `error` is an object with string `code` and `message`. */
function isCanonicalPayload(payload: unknown): payload is { error: Record<string, unknown> } {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return false;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return typeof code === 'string' && typeof message === 'string';
}

/**
 * FEAT-IMP-01 D10: canonical envelope with meta.correlation_id for every error on /raw-imports,
 * including guard rejections. A non-HTTP error becomes 500 INTERNAL_ERROR without its detail. A
 * plain Nest HttpException (built-ins put a string in `error`) keeps a 4xx status as HTTP_ERROR,
 * never its free-text message; its 5xx becomes the retryable 503 SERVICE_UNAVAILABLE.
 */
@Catch()
export class RawImportsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const correlation_id =
      http.getRequest<Request & { correlationId?: string }>()?.correlationId ??
      normalizeCorrelationId();
    const meta = { correlation_id };
    if (!(exception instanceof HttpException)) {
      console.error('[RawImports] Unhandled error', {
        name: exception instanceof Error ? exception.name : typeof exception,
        correlation_id,
      });
      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Đã xảy ra lỗi, vui lòng thử lại',
          retryable: true,
        },
        meta,
      });
    }
    const status = exception.getStatus();
    const payload = exception.getResponse();
    if (isCanonicalPayload(payload)) return res.status(status).json({ error: payload.error, meta });
    const error =
      status >= 500
        ? { code: 'SERVICE_UNAVAILABLE', message: 'Dịch vụ tạm thời gián đoạn', retryable: true }
        : { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false };
    return res.status(status >= 500 ? 503 : status).json({ error, meta });
  }
}
