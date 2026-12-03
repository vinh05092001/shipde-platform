import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

type Field = { field: string; code: string; message?: string };
type CanonicalError = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: Field[];
};

const UNAVAILABLE = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'Dịch vụ tài khoản hãng tạm thời không khả dụng',
  retryable: true,
};

function str(value: unknown): value is string {
  return typeof value === 'string';
}

/** Rebuilds only the documented error members; anything else in the payload is dropped. */
export function canonicalError(payload: unknown): CanonicalError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable, next_action, fields } = error as Record<string, unknown>;
  if (!str(code) || !str(message) || typeof retryable !== 'boolean') return null;
  const out: CanonicalError = { code, message, retryable };
  if (str(next_action) && next_action) out.next_action = next_action;
  if (Array.isArray(fields)) {
    out.fields = fields
      .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
      .filter((f) => str(f.field) && str(f.code))
      .map((f) => ({
        field: f.field as string,
        code: f.code as string,
        ...(str(f.message) && { message: f.message }),
      }));
  }
  return out;
}

/**
 * Canonical error envelope for /carrier-accounts (FEAT-CAR-02, FEAT-CAR-03). Catches everything:
 * a well-formed canonical payload passes through rebuilt, any other 4xx becomes HTTP_ERROR and
 * any 5xx or non-HTTP failure becomes 503 SERVICE_UNAVAILABLE. A 401 SESSION_INVALID always
 * tells the client to LOGIN (AC-SESS-06), including one raised by the in-transaction re-check.
 */
@Catch()
export class CarrierAccountsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    const http = exception instanceof HttpException;
    const status = http ? exception.getStatus() : 503;
    let error = http ? canonicalError(exception.getResponse()) : null;
    if (!error && status >= 500) {
      // Only the class name: a message could echo a credential or carrier response.
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Carrier account request failed',
          correlationId,
          metadata: { error: (exception as object | null)?.constructor?.name ?? typeof exception },
        })
      );
    }
    error ??=
      status >= 500
        ? UNAVAILABLE
        : { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false };
    if (status === 401 && error.code === 'SESSION_INVALID' && !error.next_action) {
      error = { ...error, next_action: 'LOGIN' };
    }
    res
      .status(error === UNAVAILABLE ? 503 : status)
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ error, meta: { correlation_id: correlationId } }));
  }
}
