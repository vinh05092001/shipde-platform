import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import type { ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { formatStructuredLog } from '@shipde/config';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';

type ErrorBody = Record<string, unknown>;

const GENERIC = 'Yêu cầu không được xử lý';
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
};

/** Fields are rebuilt from their three string members, so nothing else an error carries leaks. */
function cleanFields(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((f) => {
    const { field, code, message } = (f ?? {}) as Record<string, unknown>;
    return typeof field === 'string' && typeof code === 'string' && typeof message === 'string'
      ? [{ field, code, message }]
      : [];
  });
}

/** A canonical `error` rebuilt from string code/message, boolean retryable and string next_action. */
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
 * Canonical envelope with meta.correlation_id for every /rates/versions failure (FEAT-RATE-02 D7),
 * written with `res.end` and `Cache-Control: private, no-store`. Canonical payloads pass through
 * rebuilt; other HTTP errors get a generic code (5xx: 503); anything else is 500 INTERNAL_ERROR.
 */
@Catch()
export class RateVersionsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    const correlation_id = correlationOf(req, res);
    const send = (status: number, error: ErrorBody) =>
      sendJson(res, status, { error, meta: { correlation_id } });
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const canonical = canonicalError(exception.getResponse());
      if (canonical) {
        // lockAndAuthorizeActor's in-transaction recheck can omit the SessionInvalid LOGIN action.
        if (status === 401 && canonical.code === 'SESSION_INVALID' && !canonical.next_action)
          canonical.next_action = 'LOGIN';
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
    // Only the error class is logged: driver messages can echo query arguments. A client-supplied
    // correlation id is logged only when it is a UUID; otherwise a fresh id stands in for it.
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Rate version request failed',
        correlationId: UUID.test(correlation_id) ? correlation_id : `withheld:${randomUUID()}`,
        metadata: {
          error: exception instanceof Error ? exception.constructor.name : typeof exception,
        },
      })
    );
    return send(500, {
      code: 'INTERNAL_ERROR',
      message: 'Hệ thống đang gặp sự cố, vui lòng thử lại',
      retryable: true,
    });
  }
}
