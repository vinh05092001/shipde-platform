import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { isUuid } from '../orders/order-input';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
};
const GENERIC = 'Yêu cầu không được xử lý';
const UNAVAILABLE = { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true };

function logFailure(exception: unknown, correlationId: string): void {
  const error = exception instanceof Error ? exception.constructor.name : typeof exception;
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message: 'Return evidence request failed',
      // A client-chosen id may hold personal data: only a UUID is logged verbatim.
      correlationId: isUuid(correlationId) ? correlationId : `withheld:${randomUUID()}`,
      metadata: { error },
    })
  );
}

const text = (value: unknown): value is string => typeof value === 'string';

/** A canonical `error`: string code and message, boolean retryable; fields rebuilt, never echoed. */
function canonicalError(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const { code, message, retryable, next_action, fields } = error as Record<string, unknown>;
  if (!text(code) || !text(message) || typeof retryable !== 'boolean') return null;
  const out: Record<string, unknown> = { code, message, retryable };
  if (text(next_action)) out.next_action = next_action;
  if (Array.isArray(fields))
    out.fields = fields
      .filter((f) => f && typeof f === 'object')
      .map((f) => {
        const { field, code: fieldCode, message: fieldMessage } = f as Record<string, unknown>;
        return Object.fromEntries(
          Object.entries({ field, code: fieldCode, message: fieldMessage }).filter(([, v]) =>
            text(v)
          )
        );
      });
  return out;
}

/**
 * Canonical envelope for every direct-evidence error (FEAT-RET-04 D5). Canonical exceptions pass
 * through; other HTTP errors get a generic code (5xx: 503); anything else is 500 INTERNAL_ERROR.
 * Unexpected failures write one structured line with the class name only.
 */
@Catch()
export class ReturnEvidenceExceptionFilter implements ExceptionFilter {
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
    if (!(exception instanceof HttpException)) {
      logFailure(exception, correlation_id);
      const error = {
        code: 'INTERNAL_ERROR',
        message: 'Lỗi hệ thống, vui lòng thử lại',
        retryable: true,
      };
      return res.status(500).json({ error, meta });
    }
    const status = exception.getStatus();
    const canonical = canonicalError(exception.getResponse());
    if (canonical) {
      if (status >= 500) logFailure(exception, correlation_id);
      // lockAndAuthorizeActor's 401 may lack next_action; the SessionInvalid contract requires it.
      if (status === 401 && canonical.code === 'SESSION_INVALID') canonical.next_action = 'LOGIN';
      return res.status(status).json({ error: canonical, meta });
    }
    if (status >= 500) {
      logFailure(exception, correlation_id);
      return res.status(503).json({ error: UNAVAILABLE, meta });
    }
    const error = { code: CODES[status] ?? 'HTTP_ERROR', message: GENERIC, retryable: false };
    return res.status(status).json({ error, meta });
  }
}
