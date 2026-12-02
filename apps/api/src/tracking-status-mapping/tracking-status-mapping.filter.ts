import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

interface CanonicalError {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: unknown[];
}

/**
 * Passes an error through only when it is already canonical: string code and message, boolean
 * retryable, and a string or absent next_action. Fields are kept only as an array.
 */
export function canonicalError(payload: unknown): CanonicalError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const e = error as Record<string, unknown>;
  if (typeof e.code !== 'string' || typeof e.message !== 'string') return null;
  if (typeof e.retryable !== 'boolean') return null;
  if (e.next_action !== undefined && typeof e.next_action !== 'string') return null;
  return {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    ...(e.next_action !== undefined && { next_action: e.next_action as string }),
    ...(Array.isArray(e.fields) && { fields: e.fields }),
  };
}

/**
 * Canonical error envelope for /tracking/status-mappings (FEAT-TRK-03 D7), guard errors included.
 * A non-canonical 4xx becomes HTTP_ERROR; any 5xx or non-HTTP failure becomes a retryable 503
 * SERVICE_UNAVAILABLE without detail, logged by class name only.
 */
@Catch()
export class TrackingStatusMappingFilter implements ExceptionFilter {
  private readonly logger = new Logger('TrackingStatusMappingFilter');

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
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 400 && status < 500) {
      const canonical = canonicalError((exception as HttpException).getResponse());
      const error = canonical ?? {
        code: 'HTTP_ERROR',
        message: 'Yêu cầu không được xử lý',
        retryable: false,
      };
      return res.status(status).json({ error, meta });
    }
    const kind =
      exception !== null && typeof exception === 'object'
        ? exception.constructor?.name || 'Object'
        : typeof exception;
    this.logger.error(`Unexpected ${kind} (correlation_id=${correlationId})`);
    return res.status(503).json({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Không thể tra cứu trạng thái vận chuyển lúc này',
        retryable: true,
      },
      meta,
    });
  }
}
