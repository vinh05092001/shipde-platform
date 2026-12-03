import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { isUuid } from '../orders/order-input';

type ErrorBody = Record<string, unknown>;

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
};
const GENERIC = 'Yêu cầu không được xử lý';

function logFailure(exception: unknown, correlationId: string): void {
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message: 'Return issue case request failed',
      // A client-chosen id may hold personal data: only a UUID is logged verbatim.
      correlationId: isUuid(correlationId) ? correlationId : `withheld:${randomUUID()}`,
      metadata: {
        error: exception instanceof Error ? exception.constructor.name : typeof exception,
      },
    })
  );
}

const text = (value: unknown): value is string => typeof value === 'string';

/** A canonical `error` rebuilt from its typed members; fields keep string field/code/message only. */
function canonicalError(payload: unknown): ErrorBody | null {
  const error = (payload as { error?: unknown } | null)?.error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const { code, message, retryable, next_action, fields } = error as ErrorBody;
  if (!text(code) || !text(message) || typeof retryable !== 'boolean') return null;
  const out: ErrorBody = { code, message, retryable };
  if (text(next_action)) out.next_action = next_action;
  if (Array.isArray(fields))
    out.fields = fields.flatMap((f) => {
      const { field, code: c, message: m } = (f ?? {}) as ErrorBody;
      return text(field) && text(c) && text(m) ? [{ field, code: c, message: m }] : [];
    });
  return out;
}

/**
 * Canonical envelope for every return issue case error (FEAT-RET-06 D7), written with res.end and
 * `private, no-store` (no ETag). Canonical exceptions pass through rebuilt; other HTTP errors get a
 * generic code (5xx: 503); anything else is 500 INTERNAL_ERROR. Every 5xx writes one structured
 * line naming the error class only.
 */
@Catch()
export class ReturnIssueExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    const send = (status: number, error: ErrorBody) =>
      res
        .status(status)
        .setHeader('Cache-Control', 'private, no-store')
        .setHeader('Content-Type', 'application/json; charset=utf-8')
        .end(JSON.stringify({ error, meta: { correlation_id } }));
    if (!(exception instanceof HttpException)) {
      logFailure(exception, correlation_id);
      return send(500, {
        code: 'INTERNAL_ERROR',
        message: 'Lỗi hệ thống, vui lòng thử lại',
        retryable: true,
      });
    }
    const status = exception.getStatus();
    const canonical = canonicalError(exception.getResponse());
    if (status >= 500) logFailure(exception, correlation_id);
    if (canonical) {
      // lockAndAuthorizeActor's 401 may lack next_action; the SessionInvalid contract requires it.
      if (status === 401 && canonical.code === 'SESSION_INVALID') canonical.next_action = 'LOGIN';
      return send(status, canonical);
    }
    if (status >= 500)
      return send(503, { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true });
    return send(status, {
      code: CODES[status] ?? 'HTTP_ERROR',
      message: GENERIC,
      retryable: false,
    });
  }
}
