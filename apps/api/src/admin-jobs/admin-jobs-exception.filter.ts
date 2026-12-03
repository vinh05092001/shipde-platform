import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

const UNAVAILABLE = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'Chưa tải được hàng đợi hệ thống',
  retryable: true,
};
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** res.end, not res.json: Express adds no ETag, so a 304 is unreachable on this route. */
export function sendJson(res: Response, status: number, body: unknown) {
  res
    .status(status)
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .setHeader('Cache-Control', 'private, no-store')
    .end(JSON.stringify(body));
}

/** A client-supplied correlation ID may hold a phone number: log it only in UUID form. */
export function logCorrelation(id: string): string {
  return UUID.test(id) ? id : `withheld:${randomUUID()}`;
}

/** The canonical error, keeping only well-typed fields; null when the payload is not canonical. */
export function canonicalError(payload: unknown, status: number) {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable, next_action, fields } = error as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean')
    return null;
  // The SessionInvalid response promises next_action LOGIN on every 401 SESSION_INVALID.
  const action =
    status === 401 && code === 'SESSION_INVALID'
      ? 'LOGIN'
      : typeof next_action === 'string'
        ? next_action
        : undefined;
  return {
    code,
    message,
    retryable,
    ...(action !== undefined && { next_action: action }),
    ...(Array.isArray(fields) && { fields }),
  };
}

/**
 * Canonical envelope for /admin/jobs (FEAT-ADM-02). Catches everything: guard 401/403 keep their
 * status, a non-canonical 4xx becomes HTTP_ERROR, and any 5xx or non-HTTP failure becomes the
 * retryable 503. Only the error class is logged, never its message.
 */
@Catch()
export class AdminJobsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    const meta = { correlation_id: correlationId };
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    const error =
      exception instanceof HttpException ? canonicalError(exception.getResponse(), status) : null;
    if (error && status < 500) return sendJson(res, status, { error, meta });
    if (status >= 500) {
      const name =
        exception && typeof exception === 'object' ? exception.constructor.name : typeof exception;
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'admin jobs request failed',
          correlationId: logCorrelation(correlationId),
          metadata: { error: name },
        })
      );
      return sendJson(res, 503, { error: UNAVAILABLE, meta });
    }
    const httpError = { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false };
    return sendJson(res, status, { error: httpError, meta });
  }
}
