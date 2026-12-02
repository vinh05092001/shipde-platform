import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
};

/** A payload passes through only in the canonical shape; anything else is rebuilt by status. */
function canonical(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = payload.error as Record<string, unknown> | null;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const { code, message, retryable, next_action } = error;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean')
    return null;
  if (next_action !== undefined && typeof next_action !== 'string') return null;
  return error;
}

/**
 * Canonical envelope for every /policies/settlement error (FEAT-SET-01 D8). Canonical exceptions
 * pass through; other HTTP errors get a generic code by status (5xx becomes a retryable 503);
 * anything else is 500 INTERNAL_ERROR with no detail.
 */
@Catch()
export class SettlementPoliciesExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(SettlementPoliciesExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    const meta = { correlation_id };
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const passed = canonical(exception.getResponse());
      if (passed) return res.status(status).json({ error: passed, meta });
      if (status >= 500) {
        const error = {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Hệ thống đang bận',
          retryable: true,
        };
        return res.status(503).json({ error, meta });
      }
      const code = CODES[status] ?? 'HTTP_ERROR';
      const error = { code, message: 'Yêu cầu không được xử lý', retryable: false };
      return res.status(status).json({ error, meta });
    }
    // Only the constructor name is logged: messages and `.name` can carry query arguments.
    const kind =
      exception !== null && typeof exception === 'object'
        ? String(exception.constructor?.name ?? 'Object')
        : typeof exception;
    this.logger.error(
      `settlement policy request failed kind=${kind} correlation_id=${correlation_id}`
    );
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Lỗi hệ thống, vui lòng thử lại', retryable: true },
      meta,
    });
  }
}
