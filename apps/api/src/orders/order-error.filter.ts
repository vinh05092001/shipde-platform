import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger } from '@nestjs/common';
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
