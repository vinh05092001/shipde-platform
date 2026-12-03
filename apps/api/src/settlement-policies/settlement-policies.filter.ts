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

type FieldError = { field: string; code: string; message?: string };
type CanonicalError = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: FieldError[];
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Each entry is rebuilt from `field`, `code` and `message` only; a malformed entry rejects all. */
function fieldErrors(raw: unknown): FieldError[] | null {
  if (!Array.isArray(raw)) return null;
  const out: FieldError[] = [];
  for (const entry of raw) {
    if (!isObject(entry) || typeof entry.field !== 'string' || typeof entry.code !== 'string')
      return null;
    if (entry.message !== undefined && typeof entry.message !== 'string') return null;
    out.push({
      field: entry.field,
      code: entry.code,
      ...(entry.message !== undefined && { message: entry.message }),
    });
  }
  return out;
}

/**
 * A payload passes through only in the canonical shape, rebuilt from the contract's keys; anything
 * else is rebuilt by status.
 */
function canonical(payload: unknown): CanonicalError | null {
  if (!isObject(payload) || !isObject(payload.error)) return null;
  const { code, message, retryable, next_action, fields } = payload.error;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean')
    return null;
  if (next_action !== undefined && typeof next_action !== 'string') return null;
  const rebuilt = fields === undefined ? undefined : fieldErrors(fields);
  if (rebuilt === null) return null;
  return {
    code,
    message,
    retryable,
    ...(next_action !== undefined && { next_action }),
    ...(rebuilt && { fields: rebuilt }),
  };
}

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** A client-chosen correlation id (it may be a phone number) is never logged verbatim. */
const logCorrelation = (id: string) => (UUID.test(id) ? id : `withheld:${randomUUID()}`);

function className(exception: unknown): string {
  if (exception === null || typeof exception !== 'object') return typeof exception;
  const name: unknown = (exception as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === 'string' && name ? name : 'Object';
}

/**
 * Canonical envelope for every /policies/settlement error (FEAT-SET-01 D8). Canonical exceptions
 * pass through; other HTTP errors get a generic code by status (5xx becomes a retryable 503);
 * anything else is 500 INTERNAL_ERROR with no detail. Bodies are written with `res.end`, so Express
 * adds no ETag.
 */
@Catch()
export class SettlementPoliciesExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    const meta = { correlation_id };
    const send = (status: number, error: CanonicalError) => {
      res.status(status);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error, meta }));
    };
    // Production runs Nest with logger:false, so the structured line goes to the console. Only the
    // constructor name is logged: messages and `.name` can carry query arguments.
    const log = () =>
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'settlement policy request failed',
          correlationId: logCorrelation(correlation_id),
          metadata: { error: className(exception) },
        })
      );
    // D12: every 5xx (canonical or not, HTTP or not) logs before any response is written.
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 500) log();
    if (exception instanceof HttpException) {
      const passed = canonical(exception.getResponse());
      // The contract's 401 SESSION_INVALID always tells the client to log in again, also when
      // the in-transaction check (lockAndAuthorizeActor) raised it without an action.
      if (passed && status === 401 && passed.code === 'SESSION_INVALID' && !passed.next_action)
        passed.next_action = 'LOGIN';
      if (passed) return send(status, passed);
      if (status >= 500)
        return send(503, {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Hệ thống đang bận',
          retryable: true,
        });
      const code = CODES[status] ?? 'HTTP_ERROR';
      return send(status, { code, message: 'Yêu cầu không được xử lý', retryable: false });
    }
    return send(500, {
      code: 'INTERNAL_ERROR',
      message: 'Lỗi hệ thống, vui lòng thử lại',
      retryable: true,
    });
  }
}
