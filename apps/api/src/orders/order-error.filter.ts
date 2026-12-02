import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { ExceptionFilter } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request } from 'express';
import { CanonicalApiException } from '../auth/auth.service';
import { SupportExceptionFilter } from '../support/support-exception.filter';

/**
 * Canonical envelope with meta.correlation_id for every /orders failure. HTTP errors pass through the
 * shared filter; anything else (a database timeout, say) becomes 500 INTERNAL_ERROR with no detail.
 */
@Catch()
export class OrderErrorFilter extends SupportExceptionFilter {
  private readonly logger = new Logger('Orders');

  override catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof CanonicalApiException) return super.catch(exception, host);
    if (exception instanceof HttpException && exception.getStatus() === HttpStatus.BAD_REQUEST) {
      // Malformed JSON: Nest maps the body parser's error to a plain 400. Its message is not echoed.
      const fields = [{ field: 'body', code: 'INVALID_JSON', message: 'Body phải là JSON hợp lệ' }];
      const invalid = new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Thông tin đơn hàng chưa hợp lệ',
        false,
        undefined,
        fields
      );
      return super.catch(invalid, host);
    }
    if (exception instanceof HttpException) return super.catch(exception, host);
    const parser = bodyParserRejection(exception);
    if (parser) return super.catch(parser, host);
    // Only the error class is logged: driver messages can echo recipient data.
    this.logger.error(
      `Unhandled ${exception instanceof Error ? exception.constructor.name : typeof exception}`
    );
    const internal = new CanonicalApiException(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'INTERNAL_ERROR',
      'Hệ thống đang gặp sự cố, vui lòng thử lại',
      true
    );
    return super.catch(internal, host);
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
