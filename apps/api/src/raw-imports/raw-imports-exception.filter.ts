import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';

/**
 * FEAT-IMP-01 D10: canonical envelope with meta.correlation_id for every error on /raw-imports,
 * including guard rejections. A non-HTTP error becomes 500 INTERNAL_ERROR without its detail.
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
    const payload = exception.getResponse();
    const error =
      payload && typeof payload === 'object' && 'error' in payload
        ? (payload as { error: unknown }).error
        : { code: 'HTTP_ERROR', message: exception.message, retryable: false };
    return res.status(exception.getStatus()).json({ error, meta });
  }
}
