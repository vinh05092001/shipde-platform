import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

/**
 * Canonical error envelope for /attachments (FEAT-COM-06). The shared CanonicalExceptionFilter
 * returns only `error`; this one also catches guard exceptions and adds meta.correlation_id
 * matching the response header, as the support and carrier-account filters do.
 */
@Catch(HttpException)
export class AttachmentsExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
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
