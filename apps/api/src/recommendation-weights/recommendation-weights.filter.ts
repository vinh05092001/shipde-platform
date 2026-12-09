import { capabilityErrorFields } from '../auth/shop-entitlement';
import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { auditCorrelationId } from './weights-access';

const CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};
const GENERIC = 'Yêu cầu không được xử lý';

/** A client-chosen correlation id may hold personal data: log it only when it is a UUID. */
function logCorrelation(id: string) {
  return auditCorrelationId(id) ?? `withheld:${randomUUID()}`;
}

type FieldError = { field: string; code: string; message: string };
type CanonicalError = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: FieldError[];
};

/** Field entries rebuilt from their string parts only; anything else is dropped. */
function fieldsOf(raw: unknown): FieldError[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const fields = raw.flatMap((f) => {
    const { field, code, message } = (f ?? {}) as Record<string, unknown>;
    const ok = typeof field === 'string' && typeof code === 'string' && typeof message === 'string';
    return ok ? [{ field, code, message }] : [];
  });
  return fields.length ? fields : undefined;
}

/**
 * The error of a CanonicalApiException, rebuilt from its well-formed parts: string code and message,
 * boolean retryable, string next_action when present. A 401 SESSION_INVALID always says LOGIN, as
 * the SessionInvalid contract requires.
 */
export function canonicalError(payload: unknown, status: number): CanonicalError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const { code, message, retryable, next_action, fields, capability } = error as Record<
    string,
    unknown
  >;
  if (typeof code !== 'string' || typeof message !== 'string' || typeof retryable !== 'boolean')
    return null;
  const out: CanonicalError = {
    code,
    message,
    retryable,
    ...capabilityErrorFields(code, capability),
  };
  if (typeof next_action === 'string') out.next_action = next_action;
  if (status === 401 && code === 'SESSION_INVALID') out.next_action = 'LOGIN';
  const rebuilt = fieldsOf(fields);
  if (rebuilt) out.fields = rebuilt;
  return out;
}

function send(res: Response, status: number, body: unknown) {
  // res.end, not res.json: Express would add an ETag to the error body.
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/**
 * Canonical envelope for every recommendation weight error (FEAT-SEL-02 D7), guard failures
 * included. Canonical exceptions pass through rebuilt; other HTTP errors get a generic code and any
 * 5xx becomes 503; anything else is 500 INTERNAL_ERROR, logged by class name only.
 */
@Catch()
export class RecommendationWeightsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { correlationId?: string }>();
    const res = http.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    const meta = { correlation_id };
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const canonical = canonicalError(exception.getResponse(), status);
      if (canonical) return send(res, status, { error: canonical, meta });
      if (status >= 500) {
        const error = { code: 'SERVICE_UNAVAILABLE', message: GENERIC, retryable: true };
        return send(res, 503, { error, meta });
      }
      const error = { code: CODES[status] ?? 'HTTP_ERROR', message: GENERIC, retryable: false };
      return send(res, status, { error, meta });
    }
    // The class name only: messages and the writable `name` can echo query arguments.
    const kind =
      exception instanceof Error ? exception.constructor.name || 'Error' : typeof exception;
    // Production runs Nest with `logger: false` (main.ts), so a Nest Logger line would be lost.
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Recommendation weights request failed',
        correlationId: logCorrelation(correlation_id),
        metadata: { error: kind },
      })
    );
    const error = {
      code: 'INTERNAL_ERROR',
      message: 'Lỗi hệ thống, vui lòng thử lại',
      retryable: true,
    };
    return send(res, 500, { error, meta });
  }
}
