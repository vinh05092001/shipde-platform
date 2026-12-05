import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { isUuid } from './support-access.input';

const GENERIC = 'Yêu cầu không được xử lý';

/** Only a well-formed canonical error passes; `fields` are rebuilt from their string parts. */
export function canonicalError(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const e = (payload as { error: unknown }).error as Record<string, unknown> | null;
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  const { code, message, retryable, next_action, fields } = e;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean') {
    return null;
  }
  if (next_action !== undefined && typeof next_action !== 'string') return null;
  const out: Record<string, unknown> = { code, message, retryable };
  if (next_action !== undefined) out.next_action = next_action;
  if (Array.isArray(fields)) {
    out.fields = fields.flatMap((f: Record<string, unknown> | null) => {
      if (!f || typeof f.field !== 'string' || typeof f.code !== 'string') return [];
      const entry: Record<string, string> = { field: f.field, code: f.code };
      if (typeof f.message === 'string') entry.message = f.message;
      return [entry];
    });
  }
  return out;
}

/**
 * Canonical envelope for every /support/access-grants error, guard errors included (D7). Written
 * with res.end so Express adds no ETag. A 401 SESSION_INVALID without next_action (the shared
 * in-transaction recheck can throw one) gets LOGIN; other non-canonical 4xx are HTTP_ERROR, 5xx
 * are 503; anything that is not an HttpException is a logged 500 without detail.
 */
@Catch()
export class SupportAccessExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { correlationId?: string }>();
    const res = http.getResponse<Response>();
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
      const canonical = canonicalError(exception.getResponse());
      if (canonical) {
        if (status === 401 && canonical.code === 'SESSION_INVALID' && !canonical.next_action) {
          canonical.next_action = 'LOGIN';
        }
        return send(status, canonical);
      }
      if (status >= 500) {
        return send(503, { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true });
      }
      return send(status, { code: 'HTTP_ERROR', message: GENERIC, retryable: false });
    }
    // Class name only: messages and stacks can carry query arguments or connection detail.
    const kind =
      exception !== null && typeof exception === 'object'
        ? exception.constructor?.name || 'Object'
        : typeof exception;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Support access request failed',
        correlationId: isUuid(correlation_id) ? correlation_id : `withheld:${randomUUID()}`,
        metadata: { error: kind },
      })
    );
    return send(500, {
      code: 'INTERNAL_ERROR',
      message: 'Lỗi hệ thống, vui lòng thử lại',
      retryable: true,
    });
  }
}
