import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { formatStructuredLog } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { SupportExceptionFilter } from '../support/support-exception.filter';

/**
 * Canonical envelope for every draft error. HTTP errors pass through the support filter unchanged;
 * anything else (a storage failure) becomes 500 INTERNAL_ERROR without detail, since a message
 * could echo draft text, but still with meta.correlation_id.
 */
@Catch()
export class DraftsExceptionFilter extends SupportExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof HttpException) return super.catch(exception, host);
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Draft request failed',
        metadata: { error: exception instanceof Error ? exception.name : typeof exception },
      })
    );
    return super.catch(
      new CanonicalApiException(500, 'INTERNAL_ERROR', 'Không thể xử lý bản nháp lúc này', true),
      host
    );
  }
}
