import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'RESOURCE_NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

const str = (value: unknown): value is string => typeof value === 'string';

/** Rebuilds a canonical `error` from typed fields only; anything else is not passed through. */
function canonicalError(payload: unknown) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const error = (payload as { error?: unknown }).error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const e = error as Record<string, unknown>;
  if (!str(e.code) || !str(e.message) || typeof e.retryable !== 'boolean') return null;
  if (e.next_action !== undefined && !str(e.next_action)) return null;
  const fields = Array.isArray(e.fields)
    ? e.fields
        .filter((f) => f && str(f.field) && str(f.code) && str(f.message))
        .map((f) => ({ field: f.field, code: f.code, message: f.message }))
    : undefined;
  return {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    ...(e.next_action !== undefined && { next_action: e.next_action }),
    ...(fields?.length ? { fields } : {}),
    ...(typeof e.cooldown_seconds === 'number' && { cooldown_seconds: e.cooldown_seconds }),
  };
}

/** A client-supplied correlation id may carry personal data, so only a UUID is logged (D9). */
const logCorrelation = (id: string) => (UUID.test(id) ? id : `withheld:${randomUUID()}`);

/** Structured stderr line: production runs Nest with `logger: false` (main.ts). */
function logFailure(exception: unknown, correlationId: string) {
  const name =
    exception instanceof Error ? exception.constructor.name || 'Error' : typeof exception;
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message: 'Attachment request failed',
      correlationId: logCorrelation(correlationId),
      metadata: { error: name },
    })
  );
}

/**
 * Canonical error envelope for /attachments (FEAT-COM-06), guard failures included, with
 * meta.correlation_id matching the response header. Only well-formed canonical errors pass
 * through; other HTTP errors get a generic message by status (a non-canonical 5xx becomes 503),
 * and an unexpected failure is a 500 INTERNAL_ERROR. Every 5xx is logged by error class name only.
 */
@Catch()
export class AttachmentsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    const meta = { correlation_id: correlationId };
    const http = exception instanceof HttpException;
    const status = http ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const error = http ? canonicalError(exception.getResponse()) : null;
    // Every 5xx is logged once by class name, never the message or the writable `name`.
    if (status >= 500) logFailure(exception, correlationId);
    if (error) {
      if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined)
        res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
      return res.status(status).json({ error, meta });
    }
    if (http && status < 500) {
      const message = 'Yêu cầu không thể xử lý.';
      const code = CODES[status] ?? 'HTTP_ERROR';
      return res.status(status).json({ error: { code, message, retryable: false }, meta });
    }
    if (http)
      return res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Dịch vụ tạm thời không khả dụng. Vui lòng thử lại sau.',
          retryable: true,
        },
        meta,
      });
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.',
        retryable: true,
      },
      meta,
    });
  }
}
