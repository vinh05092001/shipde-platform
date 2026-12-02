import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

const UNAVAILABLE = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'Dịch vụ tài khoản hãng tạm thời gián đoạn',
  retryable: true,
};

/** Passes a body through only when code and message are strings and retryable is a boolean. */
function canonical(payload: unknown) {
  const error =
    payload && typeof payload === 'object' ? (payload as { error?: unknown }).error : null;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable, next_action, fields } = error as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean')
    return null;
  return {
    code,
    message,
    retryable,
    ...(typeof next_action === 'string' && { next_action }),
    ...(Array.isArray(fields) && { fields }),
  };
}

/**
 * Canonical error envelope for /carrier-accounts (FEAT-CAR-02). Catches everything: guard and
 * service errors keep a well-formed canonical body, any other 4xx becomes HTTP_ERROR and anything
 * else the retryable 503. Bodies carry meta.correlation_id and are written without an ETag.
 */
@Catch()
export class CarrierAccountsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    const http = exception instanceof HttpException ? exception : null;
    const status = http ? http.getStatus() : 503;
    let error = http ? canonical(http.getResponse()) : null;
    if (!error) {
      error =
        status < 500
          ? { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false }
          : UNAVAILABLE;
    }
    if (status >= 500 && !http) {
      const name = exception instanceof Error ? exception.constructor.name : typeof exception;
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'carrier accounts request failed',
          correlationId,
          metadata: { error: name },
        })
      );
    }
    const code = status >= 500 && error === UNAVAILABLE ? 503 : status;
    res
      .status(code)
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .setHeader('Cache-Control', 'private, no-store')
      .end(JSON.stringify({ error, meta: { correlation_id: correlationId } }));
  }
}
