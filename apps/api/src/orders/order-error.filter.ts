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
    // Only the error class is logged: driver messages can echo recipient data.
    this.logger.error(
      `Unhandled ${exception instanceof Error ? exception.name : typeof exception}`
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

const ORDERS_PATH = /^\/api\/v1\/orders(\/|\?|$)/;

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
