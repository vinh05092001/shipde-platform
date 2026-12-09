import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from './carrier-account-input';

/**
 * Logs the error class only. A client-supplied correlation id is logged only when it is a UUID
 * (it may otherwise hold a phone number); anything else is withheld behind a fresh UUID.
 */
export function logFailure(message: string, correlationId: unknown, err?: unknown) {
  const error = err instanceof Error ? err.constructor.name : typeof err;
  const id =
    typeof correlationId === 'string' && uuid.test(correlationId)
      ? correlationId
      : `withheld:${randomUUID()}`;
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message,
      correlationId: id,
      metadata: { error },
    })
  );
}

const UNAVAILABLE = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'Dịch vụ tài khoản hãng tạm thời gián đoạn',
  retryable: true,
};

/** Field errors are rebuilt from string field, code and message; nothing else is passed on. */
function fieldErrors(fields: unknown) {
  if (!Array.isArray(fields)) return undefined;
  const out: { field: string; code: string; message: string }[] = [];
  for (const entry of fields as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const { field, code, message } = entry as Record<string, unknown>;
    if (typeof field === 'string' && typeof code === 'string' && typeof message === 'string')
      out.push({ field, code, message });
  }
  return out;
}

/** Passes a body through only when code and message are strings and retryable is a boolean. */
function canonical(payload: unknown) {
  const error =
    payload && typeof payload === 'object' ? (payload as { error?: unknown }).error : null;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable, next_action, fields, limit_key, current, limit } =
    error as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean')
    return null;
  const checked = fieldErrors(fields);
  // FEAT-ADM-06 D5: a reached limit names the limit, the current usage and the limit.
  const reached =
    code === 'SHOP_LIMIT_REACHED' &&
    typeof limit_key === 'string' &&
    Number.isInteger(current) &&
    Number.isInteger(limit)
      ? { limit_key, current, limit }
      : null;
  return {
    code,
    message,
    retryable,
    ...(typeof next_action === 'string' && next_action !== '' && { next_action }),
    // SessionInvalid promises next_action LOGIN; lockAndAuthorizeActor throws without one.
    ...(code === 'SESSION_INVALID' && typeof next_action !== 'string' && { next_action: 'LOGIN' }),
    ...(checked && { fields: checked }),
    ...reached,
  };
}

/**
 * Canonical error envelope for /carrier-accounts (FEAT-CAR-02, FEAT-CAR-03). Catches everything:
 * guard and service errors keep a well-formed canonical body, any other 4xx becomes HTTP_ERROR and
 * anything else the retryable 503. A SESSION_INVALID always tells the client to LOGIN (AC-SESS-06),
 * including one raised by the in-transaction re-check. Bodies carry meta.correlation_id and are
 * written without an ETag.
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
    const http = exception instanceof HttpException ? exception : null;
    const status = http ? http.getStatus() : 503;
    let error = http ? canonical(http.getResponse()) : null;
    // Only the class name is logged: a message could echo a credential or carrier response.
    if (!error && status >= 500)
      logFailure('carrier accounts request failed', correlationId, exception);
    if (!error) {
      error =
        status < 500
          ? { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false }
          : UNAVAILABLE;
    }
    const code = status >= 500 && error === UNAVAILABLE ? 503 : status;
    res
      .status(code)
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .setHeader('Cache-Control', 'private, no-store')
      .end(JSON.stringify({ error, meta: { correlation_id: correlationId } }));
  }
}
