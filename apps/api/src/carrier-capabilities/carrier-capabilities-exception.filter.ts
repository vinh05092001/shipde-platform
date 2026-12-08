import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

const INTERNAL = {
  code: 'INTERNAL_ERROR',
  message: 'Đã có lỗi ngoài dự kiến; hãy thử lại sau',
  retryable: true,
};

/**
 * Canonical error envelope for /carrier-capabilities (FEAT-CAR-06). Guard exceptions keep their
 * status; any other error becomes a canonical 500 without its message. Every error carries
 * meta.correlation_id matching the response header.
 */
@Catch()
export class CarrierCapabilitiesExceptionFilter implements ExceptionFilter {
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
      return res.status(500).json({ error: INTERNAL, meta });
    }
    const payload = exception.getResponse() as { error?: unknown } | string;
    const canonical = typeof payload === 'object' && payload?.error;
    const status = exception.getStatus();
    const fallback =
      status >= 500
        ? INTERNAL
        : { code: 'HTTP_ERROR', message: 'Yêu cầu không được xử lý', retryable: false };
    const error = canonical && typeof canonical === 'object' ? canonical : fallback;
    return res.status(status).json({ error, meta });
  }
}
