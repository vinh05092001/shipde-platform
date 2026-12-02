import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

type Envelope = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: unknown[];
};

/** A payload passes through only when well-formed, and only its canonical members. */
function canonical(payload: unknown): Envelope | null {
  const error =
    payload && typeof payload === 'object' && 'error' in payload ? payload.error : undefined;
  if (!error || typeof error !== 'object') return null;
  const e = error as Record<string, unknown>;
  const wellFormed =
    typeof e.code === 'string' &&
    typeof e.message === 'string' &&
    typeof e.retryable === 'boolean' &&
    (e.next_action === undefined || typeof e.next_action === 'string');
  if (!wellFormed) return null;
  const out: Envelope = {
    code: e.code as string,
    message: e.message as string,
    retryable: e.retryable as boolean,
  };
  if (typeof e.next_action === 'string') out.next_action = e.next_action;
  if (Array.isArray(e.fields)) out.fields = e.fields;
  return out;
}

/**
 * Canonical envelope for /shipping-options/serviceability (FEAT-AVL-01), guard errors included.
 * Anything else becomes HTTP_ERROR (4xx) or a retryable 503, logged by class name only.
 */
@Catch()
export class ServiceabilityExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ServiceabilityExceptionFilter.name);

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
    const error = exception instanceof HttpException ? canonical(exception.getResponse()) : null;
    if (error && ((status >= 400 && status < 500) || status === 503))
      return res.status(status).json({ error, meta });
    if (status >= 400 && status < 500) {
      return res.status(status).json({
        error: { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false },
        meta,
      });
    }
    const kind = exception instanceof Object ? exception.constructor.name : typeof exception;
    this.logger.error(`serviceability request failed ${kind} correlation_id=${correlationId}`);
    return res.status(503).json({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Chưa kiểm tra được khả năng giao lúc này',
        retryable: true,
        next_action: 'Vui lòng thử lại sau',
      },
      meta,
    });
  }
}
