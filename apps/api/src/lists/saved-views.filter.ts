import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'RESOURCE_NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
};
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const UNAVAILABLE = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'Không thể xử lý chế độ xem lúc này',
  retryable: true,
};

const isString = (value: unknown): value is string => typeof value === 'string';

/**
 * A canonical error object rebuilt from typed members only: string code and message, boolean
 * retryable, optional string next_action, and fields rebuilt from string field/code/message.
 */
function canonical(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const e = (payload as { error: unknown }).error as Record<string, unknown> | null;
  if (!e || typeof e !== 'object' || !isString(e.code) || !isString(e.message)) return null;
  if (typeof e.retryable !== 'boolean') return null;
  const error: Record<string, unknown> = {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
  };
  if (isString(e.next_action)) error.next_action = e.next_action;
  if (Array.isArray(e.fields)) {
    error.fields = e.fields
      .filter((f) => f && isString(f.field) && isString(f.code) && isString(f.message))
      .map((f: Record<string, string>) => ({ field: f.field, code: f.code, message: f.message }));
  }
  return error;
}

/**
 * FEAT-COM-02 D19: canonical envelope for every saved view error, written with `end` so no ETag is
 * added. 5xx and non-HTTP failures become retryable 503 SERVICE_UNAVAILABLE with one structured
 * log naming only the error class. A 401 SESSION_INVALID always carries next_action LOGIN.
 */
@Catch()
export class SavedViewsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    let error: Record<string, unknown> | null = null;
    if (status >= 400 && status < 500) {
      error = canonical((exception as HttpException).getResponse()) ?? {
        code: CODES[status] ?? 'HTTP_ERROR',
        message: 'Yêu cầu không hợp lệ',
        retryable: false,
      };
      if (status === 401 && error.code === 'SESSION_INVALID') error.next_action = 'LOGIN';
    } else {
      // Class name only: a driver message can echo query arguments.
      const name = (exception as { constructor?: { name?: unknown } } | null)?.constructor?.name;
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Saved list view request failed',
          correlationId: UUID.test(correlation_id) ? correlation_id : `withheld:${randomUUID()}`,
          metadata: { error: isString(name) ? name : typeof exception },
        })
      );
    }
    const code = error ? status : 503;
    res
      .status(code)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ error: error ?? UNAVAILABLE, meta: { correlation_id } }));
  }
}
