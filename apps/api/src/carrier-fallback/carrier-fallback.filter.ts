import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'RESOURCE_NOT_FOUND',
  503: 'SERVICE_UNAVAILABLE',
};

interface CanonicalError {
  code: string;
  message: string;
  retryable: boolean;
}

function canonicalError(payload: unknown): CanonicalError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable } = error as Record<string, unknown>;
  const valid =
    typeof code === 'string' && typeof message === 'string' && typeof retryable === 'boolean';
  return valid ? (error as CanonicalError) : null;
}

/**
 * Canonical envelope for every error on the fallback route, guard failures included, with
 * meta.correlation_id matching the response header. Anything that is not an HttpException is a
 * defect: 500 INTERNAL_ERROR without detail, logged by name only so no data leaks (D6).
 */
@Catch()
export class CarrierFallbackExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { correlationId?: string }>();
    const res = http.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    const meta = { correlation_id };
    if (!(exception instanceof HttpException)) {
      // The class name, not the writable `name` property, which a dependency may fill (D6).
      const name =
        exception instanceof Error ? exception.constructor.name || 'Error' : typeof exception;
      // Structured stderr line: production runs Nest with `logger: false` (main.ts), so Logger would drop it (D6).
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Carrier fallback request failed',
          correlationId: correlation_id,
          metadata: { error: name },
        })
      );
      const message = 'Đã có lỗi hệ thống, vui lòng thử lại sau';
      return res
        .status(500)
        .json({ error: { code: 'INTERNAL_ERROR', message, retryable: true }, meta });
    }
    const status = exception.getStatus();
    const error = canonicalError(exception.getResponse()) ?? {
      code: CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR'),
      message: 'Yêu cầu không thể xử lý',
      retryable: status >= 500,
    };
    return res.status(status).json({ error, meta });
  }
}
