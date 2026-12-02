import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * Canonical envelope for /shipping-options/live-quotes. Catches everything: canonical HTTP errors
 * pass through, other HTTP errors keep their status under a generic code, and anything else is a
 * 500 INTERNAL_ERROR without detail. meta.correlation_id always matches the response header.
 */
@Catch()
export class QuotesErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(QuotesErrorFilter.name);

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
    const meta = { correlation_id };
    if (exception instanceof HttpException) {
      const payload = exception.getResponse();
      const error =
        payload && typeof payload === 'object' && 'error' in payload
          ? (payload as { error: unknown }).error
          : { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false };
      return res.status(exception.getStatus()).json({ error, meta });
    }
    // Only the error class name is logged: messages may carry request or provider data.
    this.logger.error(`live quote failed: ${(exception as Error)?.name ?? 'unknown'}`);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Không thể báo giá lúc này', retryable: true },
      meta,
    });
  }
}
