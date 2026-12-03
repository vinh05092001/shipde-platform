import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import type { ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { CodAmountRangeError } from './exceptions-scope';

type ErrorBody = Record<string, unknown>;

const GENERIC = 'Yêu cầu không được xử lý';
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/**
 * One structured line naming only the error class: driver messages can echo query arguments. A
 * client correlation id that is not a UUID may hold a phone number, so it is withheld, not hashed.
 */
export function logFailure(correlationId: string, exception: unknown) {
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message: 'Exception workbox request failed',
      correlationId: UUID.test(correlationId) ? correlationId : `withheld:${randomUUID()}`,
      metadata: {
        error: exception instanceof Error ? exception.constructor.name : typeof exception,
      },
    })
  );
}

/**
 * The canonical error for a failed workbox read. A canonical error passes unchanged; anything else
 * is logged once by class name. A COD that cannot be shown exactly is a data fault, so a retry
 * cannot help (500 INTERNAL_ERROR, not retryable); every other failure is a retryable 503.
 */
export function workboxFailure(correlationId: string, err: unknown): CanonicalApiException {
  if (err instanceof CanonicalApiException) return err;
  logFailure(correlationId, err);
  if (err instanceof CodAmountRangeError)
    return new CanonicalApiException(500, 'INTERNAL_ERROR', 'Hệ thống đang gặp sự cố', false);
  return new CanonicalApiException(
    503,
    'SERVICE_UNAVAILABLE',
    'Chưa tải được hộp việc ngoại lệ',
    true
  );
}

/** Fields are rebuilt from their three string members, so nothing else an error carries leaks out. */
function cleanFields(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((f) => {
    const { field, code, message } = (f ?? {}) as Record<string, unknown>;
    return typeof field === 'string' && typeof code === 'string' && typeof message === 'string'
      ? [{ field, code, message }]
      : [];
  });
}

/** A canonical `error` rebuilt from its typed members, or null so the error is mapped by status. */
function canonicalError(payload: unknown): ErrorBody | null {
  const error = (payload as { error?: unknown } | null)?.error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const e = error as ErrorBody;
  if (typeof e.code !== 'string' || typeof e.message !== 'string') return null;
  if (typeof e.retryable !== 'boolean') return null;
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
 * D7: canonical envelope with meta.correlation_id for every /exceptions failure, written with
 * res.end and `Cache-Control: private, no-store` (no ETag). Canonical payloads pass through rebuilt;
 * other HTTP errors get a generic code (5xx: 503); anything else is 500 with one structured log line
 * naming only the error class.
 */
@Catch()
export class ExceptionsErrorFilter implements ExceptionFilter {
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
        if (status === 401 && canonical.code === 'SESSION_INVALID' && !canonical.next_action)
          canonical.next_action = 'LOGIN';
        return send(status, canonical);
      }
      if (status >= 500)
        return send(503, { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true });
      return send(status, { code: 'HTTP_ERROR', message: GENERIC, retryable: false });
    }
    logFailure(correlation_id, exception);
    return send(500, {
      code: 'INTERNAL_ERROR',
      message: 'Hệ thống đang gặp sự cố, vui lòng thử lại',
      retryable: true,
    });
  }
}
