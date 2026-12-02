import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  413: 'VALIDATION_ERROR',
};

/**
 * Canonical envelope for every failure on the credential routes (FEAT-CAR-05). Framework errors
 * keep only their status; anything that is not an HttpException becomes a detail-free 500.
 */
@Catch()
export class CredentialErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    res.setHeader('Cache-Control', 'no-store');
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    const payload = exception instanceof HttpException ? exception.getResponse() : null;
    const error =
      payload && typeof payload === 'object' && 'error' in payload
        ? payload.error
        : {
            code: CODES[status] ?? (status < 500 ? 'HTTP_ERROR' : 'INTERNAL_ERROR'),
            message: status < 500 ? 'Yêu cầu không hợp lệ' : 'Đã có lỗi xảy ra',
            retryable: status >= 500,
          };
    res.status(status).json({ error, meta: { correlation_id } });
  }
}
