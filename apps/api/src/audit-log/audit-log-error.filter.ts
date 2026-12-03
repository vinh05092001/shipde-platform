import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import type { ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

type ErrorBody = Record<string, unknown>;

const GENERIC = 'Yêu cầu không được xử lý';
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** A client correlation id can hold a phone number: only a UUID is logged, else a fresh one. */
export function logCorrelation(id: string): string {
  return UUID.test(id) ? id : `withheld:${randomUUID()}`;
}

function cleanFields(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((f) => {
    const { field, code, message } = (f ?? {}) as Record<string, unknown>;
    return typeof field === 'string' && typeof code === 'string' && typeof message === 'string'
      ? [{ field, code, message }]
      : [];
  });
}

/** Rebuilds a canonical `error`, or returns null so the caller maps the error by status. */
export function canonicalError(payload: unknown): ErrorBody | null {
  const error = (payload as { error?: unknown } | null)?.error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const e = error as ErrorBody;
  if (typeof e.code !== 'string' || typeof e.message !== 'string') return null;
  if (typeof e.retryable !== 'boolean') return null;
  // `next_action` is a string only when present: 401 UNAUTHENTICATED carries none.
  if (e.next_action !== undefined && typeof e.next_action !== 'string') return null;
  const fields = cleanFields(e.fields);
  return {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    ...(e.next_action !== undefined && { next_action: e.next_action }),
    ...(fields && { fields }),
  };
}

/**
 * Canonical envelope with meta.correlation_id for every /audit-logs failure, written with res.end
 * and `Cache-Control: private, no-store`, so no ETag or cached error is produced (D6).
 */
@Catch()
export class AuditLogErrorFilter implements ExceptionFilter {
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
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const canonical = canonicalError(exception.getResponse());
      if (canonical) {
        // A session lapse found inside the read must still tell the client to sign in again.
        if (status === 401 && canonical.code === 'SESSION_INVALID' && !canonical.next_action)
          canonical.next_action = 'LOGIN';
        return send(status, canonical);
      }
      if (status >= 500)
        return send(503, { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true });
      return send(status, { code: 'HTTP_ERROR', message: GENERIC, retryable: false });
    }
    // Class name only: a driver message can echo query arguments or connection detail.
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Audit log read failed',
        correlationId: logCorrelation(correlation_id),
        metadata: {
          error:
            exception !== null && typeof exception === 'object'
              ? exception.constructor?.name || 'Object'
              : typeof exception,
        },
      })
    );
    return send(500, {
      code: 'INTERNAL_ERROR',
      message: 'Không thể tải nhật ký kiểm toán lúc này',
      retryable: true,
    });
  }
}
