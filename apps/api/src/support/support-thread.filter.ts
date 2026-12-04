import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

type Body = { error: Record<string, unknown> };

/** A payload passes through only when it is a well-formed canonical error. */
function canonical(payload: unknown): Body | undefined {
  const error = (payload as { error?: Record<string, unknown> } | null)?.error;
  if (
    !error ||
    typeof error.code !== 'string' ||
    typeof error.message !== 'string' ||
    typeof error.retryable !== 'boolean' ||
    (error.next_action !== undefined && typeof error.next_action !== 'string')
  )
    return undefined;
  return { error: { ...error } };
}

/**
 * Error envelope for the support thread routes (FEAT-SUP-01 A2): catches everything, keeps
 * meta.correlation_id, writes with res.end and `private, no-store` so no ETag is generated.
 */
@Catch()
export class SupportThreadFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    const correlationId = req.correlationId ?? normalizeCorrelationId();
    let status = exception instanceof HttpException ? exception.getStatus() : 503;
    let body = exception instanceof HttpException ? canonical(exception.getResponse()) : undefined;
    if (status >= 500) {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Support thread request failed',
          correlationId,
          metadata: { error: (exception as object | null)?.constructor?.name ?? typeof exception },
        })
      );
      if (!body) status = 503;
    }
    body ??=
      status >= 500
        ? {
            error: {
              code: 'SERVICE_UNAVAILABLE',
              message: 'Dịch vụ tạm thời gián đoạn',
              retryable: true,
            },
          }
        : { error: { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false } };
    if (status === 401 && body.error.code === 'SESSION_INVALID') body.error.next_action ??= 'LOGIN';
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined)
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    res
      .status(status)
      .setHeader(CORRELATION_ID_HEADER, correlationId)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ ...body, meta: { correlation_id: correlationId } }));
  }
}
