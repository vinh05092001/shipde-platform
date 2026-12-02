import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

type Payload = { code: string; message: string; retryable: boolean; next_action?: string };

/** A canonical payload has string code and message, boolean retryable and a string next_action if any. */
function canonical(payload: unknown): Payload | null {
  const error = (payload as { error?: unknown } | null)?.error as
    Record<string, unknown> | undefined;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable, next_action } = error;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean') {
    return null;
  }
  if (next_action !== undefined && typeof next_action !== 'string') return null;
  return error as Payload;
}

/**
 * Canonical envelope for every carrier webhook error (FEAT-TRK-01 D6). A canonical HttpException
 * passes through; another 4xx becomes HTTP_ERROR and anything else 503 SERVICE_UNAVAILABLE, which
 * the carrier retries. Only the exception's class name is logged, never its message: a message
 * could quote payload bytes.
 */
@Catch()
export class CarrierWebhooksErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { correlationId?: string }>();
    const res = http.getResponse<Response>();
    const correlationId = req.correlationId ?? normalizeCorrelationId();
    res.setHeader(CORRELATION_ID_HEADER, correlationId);
    res.setHeader('Cache-Control', 'private, no-store');
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    const payload = exception instanceof HttpException ? canonical(exception.getResponse()) : null;
    if (payload) {
      return res.status(status).json({ error: payload, meta: { correlation_id: correlationId } });
    }
    if (status >= 400 && status < 500) {
      return res.status(status).json({
        error: { code: 'HTTP_ERROR', message: 'Yêu cầu webhook không hợp lệ', retryable: false },
        meta: { correlation_id: correlationId },
      });
    }
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Carrier webhook ingestion failed',
        metadata: { error: (exception as object | null)?.constructor?.name ?? typeof exception },
      })
    );
    return res.status(503).json({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Chưa thể nhận webhook lúc này',
        retryable: true,
      },
      meta: { correlation_id: correlationId },
    });
  }
}
