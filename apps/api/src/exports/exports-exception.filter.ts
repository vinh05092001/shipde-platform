import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

/** A payload passes through only with string code, string message and boolean retryable. */
function isCanonicalPayload(payload: unknown): payload is { error: Record<string, unknown> } {
  if (!payload || typeof payload !== 'object') return false;
  const error = (payload as { error?: unknown }).error;
  if (!error || typeof error !== 'object') return false;
  const { code, message, retryable } = error as Record<string, unknown>;
  return typeof code === 'string' && typeof message === 'string' && typeof retryable === 'boolean';
}

/**
 * Canonical error envelope for /exports (FEAT-COM-05). Unlike CanonicalExceptionFilter it catches
 * every exception, guard rejections included, and adds meta.correlation_id matching the response
 * header. A non-HTTP failure, such as a database error, becomes 503 SERVICE_UNAVAILABLE.
 */
@Catch()
export class ExportsExceptionFilter implements ExceptionFilter {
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
    const meta = { correlation_id: correlationId };
    if (!(exception instanceof HttpException)) {
      // Only the error class is logged: driver messages can carry query values.
      // Structured stderr line: production runs Nest with `logger: false`, so a Nest Logger line would be lost.
      const kind =
        exception instanceof Error
          ? Object.getPrototypeOf(exception)?.constructor?.name || 'Error'
          : typeof exception;
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Export request failed',
          correlationId,
          metadata: { error: kind },
        })
      );
      return res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Không thể xử lý yêu cầu xuất dữ liệu lúc này, vui lòng thử lại sau',
          retryable: true,
        },
        meta,
      });
    }
    const payload = exception.getResponse();
    const canonical = isCanonicalPayload(payload);
    const body = canonical
      ? payload
      : { error: { code: 'HTTP_ERROR', message: exception.message, retryable: false } };
    return res.status(exception.getStatus()).json({ ...body, meta });
  }
}
