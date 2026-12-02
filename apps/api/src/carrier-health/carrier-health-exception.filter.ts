import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * Canonical error envelope for /carrier-health (FEAT-CAR-07). Also catches guard exceptions
 * (401/403) and adds meta.correlation_id matching the response header.
 */
@Catch(HttpException)
export class CarrierHealthExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    const payload = exception.getResponse();
    const body =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : { error: { code: 'HTTP_ERROR', message: String(payload), retryable: false } };
    res.status(exception.getStatus()).json({ ...body, meta: { correlation_id: correlationId } });
  }
}
