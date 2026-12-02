import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  CORRELATION_ID_HEADER,
  formatStructuredLog,
  normalizeCorrelationId,
} from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
};

interface CanonicalError {
  code: string;
  message: string;
  retryable: boolean;
}

/** Only an already canonical error object passes through; anything else is mapped by status. */
function canonicalError(payload: unknown): CanonicalError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const e = error as Record<string, unknown>;
  const ok =
    typeof e.code === 'string' && typeof e.message === 'string' && typeof e.retryable === 'boolean';
  return ok ? (error as CanonicalError) : null;
}

/** Written with res.end so Express adds no ETag (the route promises none). */
function send(res: Response, status: number, body: unknown) {
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

/**
 * Canonical envelope for /carrier-isolation. Every error carries meta.correlation_id; anything
 * that is not an HttpException becomes 500 INTERNAL_ERROR without detail.
 */
@Catch()
export class CarrierIsolationErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { correlationId?: string }>();
    const res = http.getResponse<Response>();
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    const meta = { correlation_id: correlationId };
    if (!(exception instanceof HttpException)) {
      // Class name only: the message or stack may carry provider or tenant detail.
      const kind =
        exception !== null && typeof exception === 'object'
          ? exception.constructor?.name || 'Object'
          : typeof exception;
      // Production runs Nest with `logger: false`, so write the structured line directly.
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Unexpected carrier-isolation error',
          correlationId,
          metadata: { error: kind },
        }),
      );
      const error = { code: 'INTERNAL_ERROR', message: 'Đã có lỗi xảy ra', retryable: true };
      return send(res, HttpStatus.INTERNAL_SERVER_ERROR, { error, meta });
    }
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    const status = exception.getStatus();
    const payload = exception.getResponse();
    const canonical = canonicalError(payload);
    if (canonical) return send(res, status, { error: canonical, meta });
    const code = CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR');
    const error = { code, message: 'Yêu cầu không được xử lý', retryable: status >= 500 };
    return send(res, status, { error, meta });
  }
}
