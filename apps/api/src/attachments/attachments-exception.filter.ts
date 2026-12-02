import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

/**
 * Canonical error envelope for /attachments (FEAT-COM-06). The shared CanonicalExceptionFilter
 * returns only `error`; this one also catches guard exceptions and adds meta.correlation_id
 * matching the response header, as the support and carrier-account filters do. A failure that
 * is not an HttpException becomes a 500 INTERNAL_ERROR without its internal message.
 */
@Catch()
export class AttachmentsExceptionFilter implements ExceptionFilter {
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
    if (!(exception instanceof HttpException)) {
      return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.',
          retryable: true,
        },
        meta,
      });
    }
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    const payload = exception.getResponse();
    const canonical =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof payload.error === 'object';
    const body = canonical
      ? (payload as Record<string, unknown>)
      : { error: { code: 'HTTP_ERROR', message: exception.message, retryable: false } };
    return res.status(exception.getStatus()).json({ ...body, meta });
  }
}
