import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

const UNAVAILABLE = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'Chưa tải được tình trạng kết nối',
  retryable: true,
};

/** True only for the repo's canonical body: `error` is an object with string `code` and `message`. */
function isCanonicalPayload(payload: unknown): payload is { error: Record<string, unknown> } {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return false;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return typeof code === 'string' && typeof message === 'string';
}

/**
 * Canonical error envelope for /carrier-health (FEAT-CAR-07). Catches everything: guard
 * exceptions (401/403) keep their status, and a failure outside the service (for example the
 * database during session lookup) becomes the published retryable 503 instead of Nest's bare 500.
 * Every body carries meta.correlation_id matching the response header.
 */
@Catch()
export class CarrierHealthExceptionFilter implements ExceptionFilter {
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
      return res.status(503).json({ error: UNAVAILABLE, meta });
    }
    const status = exception.getStatus();
    const payload = exception.getResponse();
    if (isCanonicalPayload(payload)) {
      return res.status(status).json({ ...payload, meta });
    }
    // A plain Nest HttpException (built-ins put a string in `error`): keep a 4xx status, never its
    // free-text message; every 5xx becomes the retryable 503.
    const error =
      status >= 500
        ? UNAVAILABLE
        : { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false };
    return res.status(status >= 500 ? 503 : status).json({ error, meta });
  }
}
