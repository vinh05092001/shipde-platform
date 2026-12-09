import { capabilityErrorFields } from '../auth/shop-entitlement';
import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { UUID } from './bank-statement-input';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'RESOURCE_NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
};

interface CanonicalError {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: Array<{ field: string; code: string; message?: string }>;
}

/** Rebuilds the canonical error from string/boolean parts only; anything else is not passed on. */
export function canonicalError(payload: unknown): CanonicalError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable, next_action, fields, capability } = error as Record<
    string,
    unknown
  >;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean') {
    return null;
  }
  const out: CanonicalError = {
    code,
    message,
    retryable,
    ...capabilityErrorFields(code, capability),
  };
  if (typeof next_action === 'string') out.next_action = next_action;
  if (Array.isArray(fields)) {
    out.fields = fields
      .filter((f) => f && typeof f.field === 'string' && typeof f.code === 'string')
      .map((f) => ({
        field: f.field,
        code: f.code,
        ...(typeof f.message === 'string' && { message: f.message }),
      }));
  }
  return out;
}

/**
 * Canonical envelope for every bank statement import error (FEAT-IMP-05 D8), guard failures
 * included, with meta.correlation_id. Non-HTTP errors are 500 INTERNAL_ERROR without detail;
 * every 5xx is logged as one structured line with the class name only.
 */
@Catch()
export class BankStatementsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { correlationId?: string }>();
    const res = http.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    const send = (status: number, error: CanonicalError) =>
      res
        .status(status)
        .setHeader('Cache-Control', 'private, no-store')
        .setHeader('Content-Type', 'application/json; charset=utf-8')
        .end(JSON.stringify({ error, meta: { correlation_id } }));
    const log = () =>
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Bank statement import failed',
          // A client-chosen correlation id may carry personal data: only a UUID is logged.
          correlationId: UUID.test(correlation_id) ? correlation_id : `withheld:${randomUUID()}`,
          metadata: {
            error: exception instanceof Error ? exception.constructor.name : typeof exception,
          },
        })
      );
    if (!(exception instanceof HttpException)) {
      log();
      const message = 'Đã có lỗi hệ thống, vui lòng thử lại sau';
      return send(500, { code: 'INTERNAL_ERROR', message, retryable: true });
    }
    const status = exception.getStatus();
    if (status >= 500) log();
    const canonical = canonicalError(exception.getResponse());
    if (canonical) {
      // The SessionInvalid contract requires next_action LOGIN on every 401 SESSION_INVALID.
      if (status === 401 && canonical.code === 'SESSION_INVALID') canonical.next_action = 'LOGIN';
      return send(status, canonical);
    }
    if (status >= 500) {
      const message = 'Dịch vụ tạm thời không khả dụng';
      return send(503, { code: 'SERVICE_UNAVAILABLE', message, retryable: true });
    }
    const message = 'Yêu cầu không thể xử lý';
    return send(status, { code: CODES[status] ?? 'HTTP_ERROR', message, retryable: false });
  }
}
