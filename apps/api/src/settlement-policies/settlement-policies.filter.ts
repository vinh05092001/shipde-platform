import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
};

/**
 * Canonical envelope for every /policies/settlement error (FEAT-SET-01 D8). Canonical exceptions
 * pass through; other HTTP errors get a generic code; anything else is 500 INTERNAL_ERROR with no
 * detail.
 */
@Catch()
export class SettlementPoliciesExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(SettlementPoliciesExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    const meta = { correlation_id };
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      if (payload && typeof payload === 'object' && 'error' in payload) {
        return res.status(status).json({ error: payload.error, meta });
      }
      const code = CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR');
      const error = { code, message: 'Yêu cầu không được xử lý', retryable: status >= 500 };
      return res.status(status).json({ error, meta });
    }
    // Only the error class is logged: driver messages can echo query arguments.
    const kind = exception instanceof Error ? exception.name : typeof exception;
    this.logger.error(
      `settlement policy request failed kind=${kind} correlation_id=${correlation_id}`
    );
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Lỗi hệ thống, vui lòng thử lại', retryable: true },
      meta,
    });
  }
}
