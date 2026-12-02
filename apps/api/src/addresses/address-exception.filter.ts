import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * Canonical error envelope for /addresses (FEAT-ADR-01). Also covers guard errors (401) and
 * unexpected failures, always with meta.correlation_id matching the response header.
 */
@Catch()
export class AddressExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    const meta = { correlation_id: correlationId };
    const payload = exception instanceof HttpException ? exception.getResponse() : null;
    if (exception instanceof HttpException && payload && typeof payload === 'object') {
      const error = 'error' in payload ? payload.error : null;
      if (error && typeof error === 'object')
        return res.status(exception.getStatus()).json({ error, meta });
      // Framework errors (e.g. a malformed JSON body) carry no canonical code.
      const status = exception.getStatus();
      const code = status === 400 ? 'VALIDATION_ERROR' : 'HTTP_ERROR';
      return res.status(status).json({
        error: { code, message: 'Yêu cầu không hợp lệ', retryable: false },
        meta,
      });
    }
    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Không thể chuẩn hóa địa chỉ lúc này',
        retryable: true,
      },
      meta,
    });
  }
}
