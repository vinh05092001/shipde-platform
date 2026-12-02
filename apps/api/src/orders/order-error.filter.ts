import { ArgumentsHost, Catch, HttpException, HttpStatus } from '@nestjs/common';
import type { ExceptionFilter } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

type ErrorBody = { error: Record<string, unknown> };

/** Passed through only when code and message are strings, retryable is a boolean and next_action, if any, a string. */
function isCanonical(payload: unknown): payload is ErrorBody {
  const error = (payload as { error?: unknown } | null)?.error as
    Record<string, unknown> | undefined;
  if (!error || typeof error !== 'object') return false;
  const next = error.next_action;
  return (
    typeof error.code === 'string' &&
    typeof error.message === 'string' &&
    typeof error.retryable === 'boolean' &&
    (next === undefined || typeof next === 'string')
  );
}

/** Any other HTTP error keeps a 4xx status as HTTP_ERROR without its free text; a 5xx becomes 503. */
function byStatus(status: number): [number, ErrorBody] {
  if (status < 500)
    return [
      status,
      { error: { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false } },
    ];
  const message = 'Hệ thống đang bận, vui lòng thử lại';
  return [503, { error: { code: 'SERVICE_UNAVAILABLE', message, retryable: true } }];
}

/**
 * Canonical envelope with meta.correlation_id for every /orders failure, written with res.end and
 * `Cache-Control: private, no-store` so an error never carries an ETag. Anything that is not an HTTP
 * error (a database timeout, say) becomes 500 INTERNAL_ERROR with no detail.
 */
@Catch()
export class OrderErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined)
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    const [status, body] = this.describe(exception, correlationId);
    res
      .status(status)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ ...body, meta: { correlation_id: correlationId } }));
  }

  private describe(exception: unknown, correlationId: string): [number, ErrorBody] {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      if (isCanonical(payload)) return [status, payload];
      // Malformed JSON: Nest maps the body parser's error to a plain 400. Its message is not echoed.
      if (status === HttpStatus.BAD_REQUEST) {
        const fields = [
          { field: 'body', code: 'INVALID_JSON', message: 'Body phải là JSON hợp lệ' },
        ];
        const message = 'Thông tin đơn hàng chưa hợp lệ';
        return [status, { error: { code: 'VALIDATION_ERROR', message, retryable: false, fields } }];
      }
      return byStatus(status);
    }
    const parser = bodyParserRejection(exception);
    if (parser) return [parser.getStatus(), parser.getResponse() as ErrorBody];
    // Production runs Nest with logger: false. Only the class is logged: driver messages can echo
    // recipient data.
    const name = (exception as { constructor?: { name?: unknown } } | null)?.constructor?.name;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Unhandled /orders failure',
        correlationId,
        metadata: { error: typeof name === 'string' ? name : typeof exception },
      })
    );
    const message = 'Hệ thống đang gặp sự cố, vui lòng thử lại';
    return [500, { error: { code: 'INTERNAL_ERROR', message, retryable: true } }];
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
