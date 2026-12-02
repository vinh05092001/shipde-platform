import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

interface CanonicalError {
  code: string;
  message: string;
  retryable: boolean;
}

/** Only an already canonical error object passes through; anything else is mapped by status. */
function canonicalError(payload: unknown): CanonicalError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const e = error as Record<string, unknown>;
  const ok =
    typeof e.code === 'string' && typeof e.message === 'string' && typeof e.retryable === 'boolean';
  return ok ? (error as CanonicalError) : null;
}

/**
 * Canonical error envelope for /carrier-address-mappings (FEAT-ADR-02), including guard errors.
 * Anything that is not an HttpException becomes 500 INTERNAL_ERROR without detail (D7).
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
      const status = exception.getStatus();
      const canonical = canonicalError(exception.getResponse());
      if (canonical) return res.status(status).json({ error: canonical, meta });
      const code =
        status === 400 ? 'VALIDATION_ERROR' : status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR';
      const error = { code, message: 'Yêu cầu không được xử lý', retryable: status >= 500 };
      return res.status(status).json({ error, meta });
    }
    // Class name only: the message or stack may carry query arguments or connection detail.
    // Production runs Nest with `logger: false`, so this writes the structured line directly.
    const kind =
      exception !== null && typeof exception === 'object'
        ? exception.constructor?.name || 'Object'
        : typeof exception;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Unexpected carrier address mapping failure',
        correlationId,
        metadata: { error: kind },
      })
    );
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
