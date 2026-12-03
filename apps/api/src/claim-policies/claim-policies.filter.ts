import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
};

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const GENERIC = 'Yêu cầu không được xử lý';
const UNAVAILABLE = { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true };

/** Never log client-supplied non-UUID correlation ids verbatim. */
function logCorrelation(id: string): string {
  return UUID.test(id) ? id : `withheld:${randomUUID()}`;
}

function logUnexpectedFailure(exception: unknown, correlationId: string): void {
  const error = exception instanceof Error ? exception.constructor.name : typeof exception;
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message: 'Claim policy request failed',
      correlationId: logCorrelation(correlationId),
      metadata: { error },
    })
  );
}

/** The `error` object of a CanonicalApiException: an object with a string code and message. */
function canonicalError(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const { code, message } = error as Record<string, unknown>;
  return typeof code === 'string' && typeof message === 'string'
    ? (error as Record<string, unknown>)
    : null;
}

/**
 * Canonical envelope for every /policies/claims error (FEAT-CLP-01 D7/D20). Canonical exceptions
 * pass through; other HTTP errors get a generic code (5xx: 503); anything else is 500
 * INTERNAL_ERROR. Unexpected failures emit one structured log line with class name only.
 */
@Catch()
export class ClaimPoliciesExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    const meta = { correlation_id };
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const canonical = canonicalError(exception.getResponse());
      if (canonical) {
        // The shared in-transaction session recheck (RbacService.lockAndAuthorizeActor) omits the
        // SessionInvalid contract's next_action; add it so a revoked session still says LOGIN.
        if (status === 401 && canonical.code === 'SESSION_INVALID' && !canonical.next_action) {
          return res.status(status).json({ error: { ...canonical, next_action: 'LOGIN' }, meta });
        }
        return res.status(status).json({ error: canonical, meta });
      }
      // A plain Nest error (e.g. BadRequestException) carries `error: "Bad Request"`: never forward it.
      if (status >= 500) {
        logUnexpectedFailure(exception, correlation_id);
        return res.status(503).json({ error: UNAVAILABLE, meta });
      }
      const error = { code: CODES[status] ?? 'HTTP_ERROR', message: GENERIC, retryable: false };
      return res.status(status).json({ error, meta });
    }
    // Only the error class is logged: driver messages can echo query arguments.
    logUnexpectedFailure(exception, correlation_id);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Lỗi hệ thống, vui lòng thử lại', retryable: true },
      meta,
    });
  }
}
