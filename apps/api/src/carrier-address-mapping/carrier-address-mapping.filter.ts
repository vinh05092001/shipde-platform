import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * Canonical error envelope for /carrier-address-mappings (FEAT-ADR-02), including guard errors.
 * Anything that is not an HttpException becomes 500 INTERNAL_ERROR without detail.
 */
@Catch()
export class CarrierAddressMappingFilter implements ExceptionFilter {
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
    if (exception instanceof HttpException) {
      const payload = exception.getResponse();
      const error =
        payload && typeof payload === 'object' && 'error' in payload ? payload.error : null;
      if (error && typeof error === 'object') {
        return res.status(exception.getStatus()).json({ error, meta });
      }
      const status = exception.getStatus();
      return res.status(status).json({
        error: {
          code: status === 400 ? 'VALIDATION_ERROR' : 'HTTP_ERROR',
          message: 'Yêu cầu không hợp lệ',
          retryable: false,
        },
        meta,
      });
    }
    return res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Không thể tra cứu mã địa chỉ của hãng lúc này',
        retryable: true,
      },
      meta,
    });
  }
}
