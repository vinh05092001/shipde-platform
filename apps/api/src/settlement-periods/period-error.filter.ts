import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { formatStructuredLog } from '@shipde/config';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { isUuid } from './period-input';

type FieldError = { field: string; code: string; message?: string };
type Payload = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: FieldError[];
};

const str = (value: unknown): value is string => typeof value === 'string';

function fieldErrors(value: unknown): FieldError[] | null {
  if (!Array.isArray(value)) return null;
  const out: FieldError[] = [];
  for (const item of value as unknown[]) {
    const f = item as Record<string, unknown> | null;
    if (!f || typeof f !== 'object' || !str(f.field) || !str(f.code)) return null;
    if (f.message !== undefined && !str(f.message)) return null;
    out.push({ field: f.field, code: f.code, ...(str(f.message) && { message: f.message }) });
  }
  return out;
}

/**
 * Rebuilds a canonical error from known keys only: string code and message, boolean retryable,
 * optional string next_action and well-formed fields. Anything malformed is not canonical, so a raw
 * message or a query is never forwarded.
 */
function canonical(value: unknown): Payload | null {
  if (!value || typeof value !== 'object') return null;
  const e = (value as { error?: unknown }).error as Record<string, unknown> | undefined;
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (!str(e.code) || !str(e.message) || typeof e.retryable !== 'boolean') return null;
  if (e.next_action !== undefined && !str(e.next_action)) return null;
  const fields = e.fields === undefined ? undefined : fieldErrors(e.fields);
  if (fields === null) return null;
  return {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    ...(str(e.next_action) && { next_action: e.next_action }),
    ...(fields && { fields }),
  };
}

/**
 * Canonical envelope with meta.correlation_id for every /audit-periods failure (FEAT-BAT-01 D7). A
 * well-formed 4xx payload is rebuilt and passed through (a 401 SESSION_INVALID always says LOGIN);
 * any other 4xx becomes HTTP_ERROR and anything else 503 SERVICE_UNAVAILABLE. Written with
 * `res.end` and `private, no-store`, so no ETag is added. Production runs Nest with `logger: false`,
 * so failures go to console.error with the exception class only, and the correlation ID only when
 * it is a UUID (a client-chosen value could hold personal data).
 */
@Catch()
export class PeriodErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<IncomingMessage>();
    const res = http.getResponse<ServerResponse>();
    const correlation_id = correlationOf(req, res);
    const send = (status: number, error: Payload) =>
      sendJson(res, status, { error, meta: { correlation_id } });
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 400 && status < 500) {
      const payload = canonical((exception as HttpException).getResponse());
      if (!payload)
        return send(status, {
          code: 'HTTP_ERROR',
          message: 'Yêu cầu không hợp lệ',
          retryable: false,
        });
      // lockAndAuthorizeActor's in-transaction recheck omits next_action; the contract requires LOGIN.
      if (status === 401 && payload.code === 'SESSION_INVALID') payload.next_action = 'LOGIN';
      return send(status, payload);
    }
    const name = (exception as { constructor?: { name?: unknown } } | null)?.constructor?.name;
    // FEAT-BAT-02 D7: a deliberate fail-closed 500 (a stored amount outside the exact VND range)
    // keeps its non-retryable payload; anything else is the retryable 503 below.
    const failClosed =
      status === 500 && exception instanceof HttpException
        ? canonical(exception.getResponse())
        : null;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Settlement period request failed',
        correlationId: isUuid(correlation_id) ? correlation_id : `withheld:${randomUUID()}`,
        metadata: { error: str(name) ? name : typeof exception },
      })
    );
    if (failClosed?.retryable === false) return send(500, failClosed);
    return send(503, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Không thể xử lý kỳ đối soát lúc này, vui lòng thử lại',
      retryable: true,
      next_action: 'RETRY',
    });
  }
}
