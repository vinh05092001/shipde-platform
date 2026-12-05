import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { isUuid } from './retention-input';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
};
const GENERIC = 'Yêu cầu không được xử lý';

type Fields = { field: string; code: string; message: string }[];

/** A canonical error: string code and message, boolean retryable; `fields` rebuilt from strings. */
function canonicalError(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const { code, message, retryable, next_action, fields } = error as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean')
    return null;
  const out: Record<string, unknown> = { code, message, retryable };
  if (typeof next_action === 'string') out.next_action = next_action;
  if (Array.isArray(fields)) {
    out.fields = fields.flatMap((f): Fields => {
      const { field, code: c, message: m } = (f ?? {}) as Record<string, unknown>;
      return typeof field === 'string' && typeof c === 'string' && typeof m === 'string'
        ? [{ field, code: c, message: m }]
        : [];
    });
  }
  return out;
}

/**
 * Canonical envelope for every /privacy/retention-policies error (FEAT-SEC-01 D7). Written with
 * `res.end` so Express adds no ETag; 4xx without a canonical payload becomes HTTP_ERROR, any 5xx
 * 503, and a non-HTTP error 500 with one structured log line naming only the error class.
 */
@Catch()
export class RetentionExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    const send = (status: number, error: Record<string, unknown>) =>
      res
        .status(status)
        .setHeader('Cache-Control', 'private, no-store')
        .setHeader('Content-Type', 'application/json; charset=utf-8')
        .end(JSON.stringify({ error, meta: { correlation_id } }));
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const canonical = status < 500 ? canonicalError(exception.getResponse()) : null;
      if (canonical) {
        // lockAndAuthorizeActor omits next_action; the SessionInvalid contract requires LOGIN.
        if (status === 401 && canonical.code === 'SESSION_INVALID' && !canonical.next_action) {
          canonical.next_action = 'LOGIN';
        }
        return send(status, canonical);
      }
      if (status < 500) {
        return send(status, {
          code: CODES[status] ?? 'HTTP_ERROR',
          message: GENERIC,
          retryable: false,
        });
      }
      this.log(exception, correlation_id);
      return send(503, { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true });
    }
    this.log(exception, correlation_id);
    return send(500, {
      code: 'INTERNAL_ERROR',
      message: 'Lỗi hệ thống, vui lòng thử lại',
      retryable: true,
    });
  }

  /** Class name only: driver messages can echo query arguments; a non-UUID id is withheld. */
  private log(exception: unknown, correlationId: string) {
    const kind =
      exception && typeof exception === 'object' ? exception.constructor.name : typeof exception;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'retention policy request failed',
        correlationId: isUuid(correlationId) ? correlationId : `withheld:${randomUUID()}`,
        metadata: { error: kind },
      })
    );
  }
}
