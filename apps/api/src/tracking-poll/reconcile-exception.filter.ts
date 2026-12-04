import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import {
  canonicalError,
  logCorrelation,
  sendJson,
} from '../admin-jobs/admin-jobs-exception.filter';

const UNAVAILABLE = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'Chưa đồng bộ được hành trình, vui lòng thử lại',
  retryable: true,
};

/**
 * Canonical envelope for the tracking reconciliation command (FEAT-TRK-02 A2b, D17): guard and
 * service 4xx keep their status, a non-canonical 4xx becomes HTTP_ERROR, any 5xx or non-HTTP
 * failure becomes the retryable 503. Only the error class is logged, never its message.
 */
@Catch()
export class TrackingReconcileExceptionFilter implements ExceptionFilter {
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
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    const error =
      exception instanceof HttpException ? canonicalError(exception.getResponse(), status) : null;
    if (error && status < 500) return sendJson(res, status, { error, meta });
    if (status >= 500) {
      const name =
        exception && typeof exception === 'object' ? exception.constructor.name : typeof exception;
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'tracking reconciliation failed',
          correlationId: logCorrelation(correlationId),
          metadata: { error: name },
        })
      );
      return sendJson(res, 503, { error: UNAVAILABLE, meta });
    }
    const httpError = { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false };
    return sendJson(res, status, { error: httpError, meta });
  }
}
