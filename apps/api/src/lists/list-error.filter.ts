import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

/**
 * FEAT-COM-02 canonical error envelope for a shared list read. Adds meta.correlation_id matching the
 * response header; an unexpected failure becomes a retryable 503 without internal details.
 */
@Catch()
export class ListErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { correlationId?: string }>();
    const res = http.getResponse<Response>();
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    const meta = { correlation_id: correlationId };
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    const payload = exception instanceof HttpException ? exception.getResponse() : null;
    if (exception instanceof HttpException && payload && typeof payload === 'object') {
      if ('error' in payload) {
        return res.status(exception.getStatus()).json({ error: payload.error, meta });
      }
    }
    const status =
      exception instanceof HttpException && exception.getStatus() < 500
        ? exception.getStatus()
        : HttpStatus.SERVICE_UNAVAILABLE;
    const error =
      status === HttpStatus.SERVICE_UNAVAILABLE
        ? {
            code: 'SERVICE_UNAVAILABLE',
            message: 'Không thể tải danh sách lúc này',
            retryable: true,
          }
        : { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false };
    return res.status(status).json({ error, meta });
  }
}
