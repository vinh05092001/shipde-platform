import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { sendError } from './shipment-draft-http';

type Payload = { code: string; message: string; retryable: boolean } & Record<string, unknown>;

/** A canonical error object: string code and message, boolean retryable, optional string next_action. */
function canonical(value: unknown): Payload | null {
  if (!value || typeof value !== 'object') return null;
  const error = (value as { error?: unknown }).error as Record<string, unknown> | undefined;
  if (!error || typeof error !== 'object') return null;
  if (typeof error.code !== 'string' || typeof error.message !== 'string') return null;
  if (typeof error.retryable !== 'boolean') return null;
  if (error.next_action !== undefined && typeof error.next_action !== 'string') return null;
  return error as Payload;
}

/**
 * Canonical envelope with meta.correlation_id for every /shipment-drafts failure (D8): guard errors,
 * validation, conflicts and anything unexpected. A well-formed 4xx payload passes through; any other
 * 4xx becomes HTTP_ERROR and anything else 503 SERVICE_UNAVAILABLE. Only the exception class is logged.
 */
@Catch()
export class ShipmentDraftErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ShipmentDrafts');

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<IncomingMessage>();
    const res = http.getResponse<ServerResponse>();
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    const payload = exception instanceof HttpException ? canonical(exception.getResponse()) : null;
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined)
      res.setHeader('Retry-After', String(exception.retryAfterSeconds));
    if (payload && status >= 400 && status < 500) return sendError(req, res, status, payload);
    if (status >= 400 && status < 500)
      return sendError(req, res, status, {
        code: 'HTTP_ERROR',
        message: 'Yêu cầu không hợp lệ',
        retryable: false,
      });
    const name = (exception as { constructor?: { name?: unknown } } | null)?.constructor?.name;
    this.logger.error(`Unhandled ${typeof name === 'string' ? name : typeof exception}`);
    return sendError(req, res, 503, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Không thể xử lý bản nháp vận đơn lúc này, vui lòng thử lại',
      retryable: true,
      next_action: 'RETRY',
    });
  }
}
