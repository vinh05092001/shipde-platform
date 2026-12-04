import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, HttpException, HttpStatus } from '@nestjs/common';
import type { ExceptionFilter } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

type ErrorBody = Record<string, unknown>;

const GENERIC = 'Yêu cầu không được xử lý';

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/**
 * The correlation id may come from the client, and an OMS could send a recipient phone. A UUID (the
 * server's own form) cannot hold one and is logged as is; any other id is withheld, not hashed (a
 * phone number's hash is easy to reverse), and the line gets a fresh server UUID instead.
 */
function logCorrelation(id: string) {
  return UUID.test(id) ? id : `withheld:${randomUUID()}`;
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

/**
 * The `error` object of a canonical payload, rebuilt: a string code and message, a boolean retryable
 * and a well-formed next_action, or null so the caller maps the error by status instead.
 */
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
    ...(typeof e.cooldown_seconds === 'number' && { cooldown_seconds: e.cooldown_seconds }),
    // FEAT-SRC-01 D25: the version a stale edit lost to, so the client can reload it.
    ...(Number.isSafeInteger(e.current_version) && { current_version: e.current_version }),
  };
}

/**
 * Canonical envelope with meta.correlation_id for every /orders failure, written with res.end and
 * `Cache-Control: private, no-store` so no ETag or cached error is ever produced. Canonical payloads
 * pass through rebuilt; other HTTP errors get a generic code (5xx: 503); anything else is 500.
 */
@Catch()
export class OrderErrorFilter implements ExceptionFilter {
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
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined)
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    const known = exception instanceof HttpException ? exception : bodyParserRejection(exception);
    if (known) {
      const status = known.getStatus();
      const canonical = canonicalError(known.getResponse());
      if (canonical) {
        // lockAndAuthorizeActor's in-transaction recheck omits the SessionInvalid contract's LOGIN.
        if (status === 401 && canonical.code === 'SESSION_INVALID' && !canonical.next_action)
          canonical.next_action = 'LOGIN';
        return send(status, canonical);
      }
      // Malformed JSON: Nest maps the body parser's error to a plain 400. Its message is not echoed.
      if (status === HttpStatus.BAD_REQUEST)
        return send(400, {
          code: 'VALIDATION_ERROR',
          message: 'Thông tin đơn hàng chưa hợp lệ',
          retryable: false,
          fields: [{ field: 'body', code: 'INVALID_JSON', message: 'Body phải là JSON hợp lệ' }],
        });
      if (status >= 500)
        return send(503, { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true });
      return send(status, { code: 'HTTP_ERROR', message: GENERIC, retryable: false });
    }
    // Only the error class is logged: driver messages can echo recipient data.
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Order request failed',
        correlationId: logCorrelation(correlation_id),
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

/**
 * Body-parser rejections other than malformed JSON (Nest maps that one to a 400) reach the filter as
 * plain errors carrying their own status: 413 for an oversized body, 415 for an unsupported charset or
 * encoding. They keep that status in the canonical envelope instead of becoming a retryable 500.
 */
function bodyParserRejection(exception: unknown) {
  const err = exception as { type?: unknown; status?: unknown } | null;
  if (typeof err?.type !== 'string' || typeof err.status !== 'number') return null;
  if (err.status === HttpStatus.PAYLOAD_TOO_LARGE)
    return new CanonicalApiException(413, 'PAYLOAD_TOO_LARGE', 'Body vượt quá dung lượng cho phép');
  if (err.status === HttpStatus.UNSUPPORTED_MEDIA_TYPE)
    return new CanonicalApiException(415, 'UNSUPPORTED_MEDIA_TYPE', 'Body phải là JSON UTF-8');
  return null;
}

/** Express routes case-insensitively, so /api/v1/Orders and /api/v1/orders/?x=1 both match. */
const ORDERS_PATH = /^\/api\/v1\/orders(?:[/?#]|$)/i;

/**
 * The JSON body parser runs before routing, so its error never reaches the controller filter. This
 * app-wide filter (APP_FILTER) gives /orders requests the same envelope and leaves every other path to
 * Nest's default handling unchanged. Controller and method filters still take precedence.
 */
@Catch()
export class OrderBodyErrorFilter implements ExceptionFilter {
  private readonly orders = new OrderErrorFilter();

  // The adapter is read per call: a testing module compiles providers before the adapter exists.
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const req = host.switchToHttp().getRequest<Request | undefined>();
    const path = req?.originalUrl ?? req?.url ?? '';
    if (host.getType() === 'http' && ORDERS_PATH.test(path))
      return this.orders.catch(exception, host);
    return new BaseExceptionFilter(this.adapterHost.httpAdapter).catch(exception, host);
  }
}
