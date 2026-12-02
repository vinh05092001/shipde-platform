import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
};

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
      const error = { code: 'INTERNAL_ERROR', message: 'Đã có lỗi xảy ra', retryable: true };
      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error, meta });
    }
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    const status = exception.getStatus();
    const payload = exception.getResponse();
    if (payload && typeof payload === 'object' && 'error' in payload) {
      return res.status(status).json({ error: payload.error, meta });
    }
    const code = CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR');
    const error = { code, message: 'Yêu cầu không được xử lý', retryable: status >= 500 };
    return res.status(status).json({ error, meta });
  }
}
