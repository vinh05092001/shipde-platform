import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

type Field = { field: string; code: string; message?: string };
type Payload = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: Field[];
  cooldown_seconds?: number;
};

function isField(value: unknown): value is Field {
  const f = value as Record<string, unknown> | null;
  return (
    typeof f === 'object' &&
    f !== null &&
    typeof f.field === 'string' &&
    typeof f.code === 'string' &&
    (f.message === undefined || typeof f.message === 'string')
  );
}

/**
 * A canonical payload has string code and message, boolean retryable, and optionally a string
 * next_action and well-formed fields. It is rebuilt from those keys only, never passed as is.
 */
function canonical(payload: unknown): Payload | null {
  const error = (payload as { error?: unknown } | null)?.error as
    | Record<string, unknown>
    | undefined;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable, next_action, fields, cooldown_seconds } = error;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean') {
    return null;
  }
  if (next_action !== undefined && typeof next_action !== 'string') return null;
  if (fields !== undefined && !(Array.isArray(fields) && fields.every(isField))) return null;
  const rebuilt: Payload = { code, message, retryable };
  if (next_action !== undefined) rebuilt.next_action = next_action;
  if (fields !== undefined) {
    rebuilt.fields = fields.map((f) => ({
      field: f.field,
      code: f.code,
      ...(f.message === undefined ? {} : { message: f.message }),
    }));
  }
  if (typeof cooldown_seconds === 'number' && Number.isFinite(cooldown_seconds)) {
    rebuilt.cooldown_seconds = cooldown_seconds;
  }
  return rebuilt;
}

/** Written with res.end so Express adds no ETag (the route promises none). */
function send(res: Response, status: number, error: Payload, correlationId: string) {
  res
    .status(status)
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify({ error, meta: { correlation_id: correlationId } }));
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
    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    const payload = exception instanceof HttpException ? canonical(exception.getResponse()) : null;
    if (payload) return send(res, status, payload, correlationId);
    if (status >= 400 && status < 500) {
      const message = 'Yêu cầu webhook không hợp lệ';
      return send(res, status, { code: 'HTTP_ERROR', message, retryable: false }, correlationId);
    }
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Carrier webhook ingestion failed',
        correlationId,
        metadata: { error: (exception as object | null)?.constructor?.name ?? typeof exception },
      })
    );
    const message = 'Chưa thể nhận webhook lúc này';
    send(res, 503, { code: 'SERVICE_UNAVAILABLE', message, retryable: true }, correlationId);
  }
}
