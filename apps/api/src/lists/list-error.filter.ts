import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

const CLIENT_ERROR_CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  429: 'RATE_LIMITED',
};

function canonicalError(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  return typeof (error as { code?: unknown }).code === 'string'
    ? (error as Record<string, unknown>)
    : null;
}

/**
 * FEAT-COM-02 canonical error envelope for a shared list read, with meta.correlation_id matching the
 * response header. A canonical 4xx passes through; any other 4xx is normalized. Every 5xx and every
 * non-HTTP failure becomes a retryable 503 SERVICE_UNAVAILABLE without internal details.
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
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 500 || status < 400) {
      return res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Không thể tải danh sách lúc này',
          retryable: true,
        },
        meta,
      });
    }
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    const error = canonicalError((exception as HttpException).getResponse()) ?? {
      code: CLIENT_ERROR_CODES[status] ?? 'REQUEST_REJECTED',
      message: 'Yêu cầu không hợp lệ',
      retryable: false,
    };
    return res.status(status).json({ error, meta });
  }
}
