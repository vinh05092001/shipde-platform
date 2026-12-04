import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A client-chosen correlation id is logged only when it is a UUID; else a fresh, unlinked one. */
export function loggableCorrelationId(id: string): string {
  return UUID.test(id) ? id : `withheld:${randomUUID()}`;
}

type FieldEntry = { field: string; code: string; message?: string };
type Envelope = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: FieldEntry[];
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Field errors rebuilt from their string members only; anything else is dropped. */
function fieldEntries(raw: unknown[]): FieldEntry[] {
  return raw.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.field !== 'string' || typeof entry.code !== 'string')
      return [];
    const out: FieldEntry = { field: entry.field, code: entry.code };
    if (typeof entry.message === 'string') out.message = entry.message;
    return [out];
  });
}

/** A payload passes through only when well-formed, and only its canonical members. */
function canonical(payload: unknown, status: number): Envelope | null {
  const e = isRecord(payload) ? payload.error : undefined;
  if (!isRecord(e)) return null;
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
  // The SessionInvalid response requires LOGIN; a shared recheck may throw it without one.
  else if (status === 401 && out.code === 'SESSION_INVALID') out.next_action = 'LOGIN';
  if (Array.isArray(e.fields)) out.fields = fieldEntries(e.fields);
  return out;
}

/**
 * Canonical envelope for /shipping-options/serviceability (FEAT-AVL-01), guard errors included.
 * Anything else becomes HTTP_ERROR (4xx) or a retryable 503, logged by class name only. Written
 * with res.end so Express adds no ETag to a no-store response.
 */
@Catch()
export class ServiceabilityExceptionFilter implements ExceptionFilter {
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
    const send = (status: number, error: Envelope) =>
      res
        .status(status)
        .setHeader('Cache-Control', 'private, no-store')
        .setHeader('Content-Type', 'application/json; charset=utf-8')
        .end(JSON.stringify({ error, meta }));
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    const error =
      exception instanceof HttpException ? canonical(exception.getResponse(), status) : null;
    if (error && ((status >= 400 && status < 500) || status === 503)) return send(status, error);
    if (status >= 400 && status < 500)
      return send(status, {
        code: 'HTTP_ERROR',
        message: 'Yêu cầu không hợp lệ',
        retryable: false,
      });
    const kind = exception instanceof Object ? exception.constructor.name : typeof exception;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'serviceability request failed',
        correlationId: loggableCorrelationId(correlationId),
        metadata: { error: kind },
      })
    );
    return send(503, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Chưa kiểm tra được khả năng giao lúc này',
      retryable: true,
      next_action: 'Vui lòng thử lại sau',
    });
  }
}
