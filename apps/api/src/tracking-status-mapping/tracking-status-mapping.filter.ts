import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

interface CanonicalFieldItem {
  field: string;
  code: string;
  message: string;
}

interface CanonicalError {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: CanonicalFieldItem[];
}

const NEXT_ACTION = /^[A-Z][A-Z0-9_]{0,63}$/;

/** A field error is kept only with string field, code and message, rebuilt from those three. */
function fieldItem(value: unknown): CanonicalFieldItem | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { field, code, message } = value as Record<string, unknown>;
  if (typeof field !== 'string' || typeof code !== 'string' || typeof message !== 'string') {
    return null;
  }
  return { field, code, message };
}

/**
 * Passes an error through only when it is already canonical: string code and message, boolean
 * retryable, a well-formed or absent next_action and well-formed or absent fields. The result is
 * rebuilt from those members, so nothing else on the exception reaches the client.
 */
export function canonicalError(payload: unknown): CanonicalError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const e = error as Record<string, unknown>;
  if (typeof e.code !== 'string' || typeof e.message !== 'string') return null;
  if (typeof e.retryable !== 'boolean') return null;
  const action = e.next_action;
  if (action !== undefined && (typeof action !== 'string' || !NEXT_ACTION.test(action))) {
    return null;
  }
  let fields: CanonicalFieldItem[] | undefined;
  if (e.fields !== undefined) {
    if (!Array.isArray(e.fields)) return null;
    fields = [];
    for (const item of e.fields) {
      const rebuilt = fieldItem(item);
      if (!rebuilt) return null;
      fields.push(rebuilt);
    }
  }
  return {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    ...(action !== undefined && { next_action: action as string }),
    ...(fields !== undefined && { fields }),
  };
}

/** Written with end(), never json(): Express send() would add an ETag and allow a 304 (D6). */
function send(res: Response, status: number, body: unknown): void {
  res
    .status(status)
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/**
 * Canonical error envelope for /tracking/status-mappings (FEAT-TRK-03 D7), guard errors included.
 * A non-canonical 4xx becomes HTTP_ERROR; any 5xx or non-HTTP failure becomes a retryable 503
 * SERVICE_UNAVAILABLE without detail, logged by class name only.
 */
@Catch()
export class TrackingStatusMappingFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    const meta = { correlation_id: correlationId };
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 400 && status < 500) {
      const canonical = canonicalError((exception as HttpException).getResponse());
      let error: CanonicalError = canonical ?? {
        code: 'HTTP_ERROR',
        message: 'Yêu cầu không được xử lý',
        retryable: false,
      };
      // A session recheck that omits next_action still tells the client to sign in again.
      if (status === 401 && error.code === 'SESSION_INVALID' && !error.next_action) {
        error = { ...error, next_action: 'LOGIN' };
      }
      return send(res, status, { error, meta });
    }
    const kind =
      exception !== null && typeof exception === 'object'
        ? exception.constructor?.name || 'Object'
        : typeof exception;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'tracking status mapping request failed',
        correlationId,
        metadata: { error: kind },
      })
    );
    return send(res, 503, {
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Không thể tra cứu trạng thái vận chuyển lúc này',
        retryable: true,
      },
      meta,
    });
  }
}
