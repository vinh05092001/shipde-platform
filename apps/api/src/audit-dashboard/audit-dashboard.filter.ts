import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
};
const GENERIC = 'Yêu cầu không được xử lý';
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

type FieldError = { field: string; code: string; message: string };

/** Passes an error object through only when it is canonical; rebuilds `fields` from strings. */
function canonicalError(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const e = error as Record<string, unknown>;
  if (
    typeof e.code !== 'string' ||
    typeof e.message !== 'string' ||
    typeof e.retryable !== 'boolean'
  )
    return null;
  const out: Record<string, unknown> = { code: e.code, message: e.message, retryable: e.retryable };
  if (typeof e.next_action === 'string') out.next_action = e.next_action;
  if (Array.isArray(e.fields)) {
    out.fields = e.fields
      .filter(
        (f): f is FieldError =>
          !!f &&
          typeof f.field === 'string' &&
          typeof f.code === 'string' &&
          typeof f.message === 'string'
      )
      .map(({ field, code, message }) => ({ field, code, message }));
  }
  return out;
}

/** Never log a client correlation id verbatim: it may hold a phone number (FEAT-SRC-02 D9). */
const logCorrelation = (id: string) => (UUID.test(id) ? id : `withheld:${randomUUID()}`);

function send(res: Response, status: number, body: unknown) {
  // end() bypasses Express send(): no ETag, so a conditional request can never yield 304.
  res
    .status(status)
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/**
 * Canonical envelope for every /audit-dashboard error, guard errors included (D8). Other HTTP errors are
 * mapped by status (5xx becomes 503); anything else is 500 INTERNAL_ERROR with one structured log.
 */
@Catch()
export class AuditDashboardFilter implements ExceptionFilter {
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
      if (canonical && status < 500) {
        // The SessionInvalid contract requires next_action LOGIN, whoever threw the 401.
        if (status === 401 && canonical.code === 'SESSION_INVALID') canonical.next_action = 'LOGIN';
        return send(res, status, { error: canonical, meta });
      }
      if (status < 500) {
        const error = { code: CODES[status] ?? 'HTTP_ERROR', message: GENERIC, retryable: false };
        return send(res, status, { error, meta });
      }
    }
    const kind =
      exception !== null && typeof exception === 'object'
        ? exception.constructor?.name || 'Object'
        : typeof exception;
    // Production runs Nest with `logger: false`; class name only, never the message or stack.
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Audit dashboard request failed',
        correlationId: logCorrelation(correlation_id),
        metadata: { error: kind },
      })
    );
    if (exception instanceof HttpException) {
      const error = { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true };
      return send(res, 503, { error, meta });
    }
    // D7: an amount beyond the safe integer range (RangeError from `vnd`) will not change on retry.
    const retryable = !(exception instanceof RangeError);
    return send(res, 500, {
      error: { code: 'INTERNAL_ERROR', message: 'Lỗi hệ thống, vui lòng thử lại', retryable },
      meta,
    });
  }
}
