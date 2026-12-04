import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
};

/** Only an envelope with a string code, a string message and a boolean retryable passes through. */
function canonicalError(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable } = error as Record<string, unknown>;
  return typeof code === 'string' && typeof message === 'string' && typeof retryable === 'boolean'
    ? (error as Record<string, unknown>)
    : null;
}

/**
 * Canonical envelope for every failure on the credential routes (FEAT-CAR-05). Framework errors
 * keep only their status; anything that is not an HttpException becomes a detail-free 500 and is
 * logged by class name only, because its message can carry query arguments or the submitted token.
 */
@Catch()
export class CredentialErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    res.setHeader('Cache-Control', 'no-store');
    const http = exception instanceof HttpException;
    if (!http) {
      const name =
        exception !== null && typeof exception === 'object'
          ? exception.constructor?.name || 'Object'
          : typeof exception;
      // Production runs Nest with `logger: false`, so the structured line is written directly.
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Unexpected carrier account lifecycle failure',
          correlationId: correlation_id,
          metadata: { error: name },
        })
      );
    }
    const status = http ? exception.getStatus() : 500;
    const error = (http && canonicalError(exception.getResponse())) || {
      code: CODES[status] ?? (status < 500 ? 'HTTP_ERROR' : 'INTERNAL_ERROR'),
      message: status < 500 ? 'Yêu cầu không hợp lệ' : 'Đã có lỗi xảy ra',
      retryable: status >= 500,
    };
    res.status(status).json({ error, meta: { correlation_id } });
  }
}
