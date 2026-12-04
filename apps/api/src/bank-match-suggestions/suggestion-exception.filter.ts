import { ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { BankStatementsExceptionFilter } from '../bank-statements/bank-statements.filter';
import { isDatabaseConnectivityError } from '../rbac/db-connectivity';

/**
 * D8 on the suggestion read: a database connectivity failure raised before the service (the
 * shared SessionGuard's session lookup) is the same retryable 503 the service gives, as at the
 * RBAC boundary. Everything else goes to FEAT-IMP-05's filter unchanged.
 */
@Catch()
export class SuggestionExceptionFilter implements ExceptionFilter {
  private readonly inner = new BankStatementsExceptionFilter();

  catch(exception: unknown, host: ArgumentsHost) {
    const mapped =
      !(exception instanceof HttpException) && isDatabaseConnectivityError(exception)
        ? new CanonicalApiException(
            503,
            'SERVICE_UNAVAILABLE',
            'Chưa tải được gợi ý khớp, hãy thử lại',
            true
          )
        : exception;
    return this.inner.catch(mapped, host);
  }
}
