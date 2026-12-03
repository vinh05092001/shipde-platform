import { randomUUID } from 'node:crypto';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type CanonicalError = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: { field: string; code: string; message: string }[];
};

/** Fields are rebuilt from their three string members, so no submitted value is echoed. */
function cleanFields(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((f) => {
    const { field, code, message } = (f ?? {}) as Record<string, unknown>;
    return typeof field === 'string' && typeof code === 'string' && typeof message === 'string'
      ? [{ field, code, message }]
      : [];
  });
}

/**
 * The repo's canonical body: `error` is an object with string `code` and `message`. It is rebuilt
 * from its known members only; a 401 SESSION_INVALID always says LOGIN (D10, A2 D11).
 */
function canonicalError(status: number, payload: unknown): CanonicalError | null {
  if (!payload || typeof payload !== 'object' || !('error' in payload)) return null;
  const error = (payload as { error: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const { code, message, retryable, next_action, fields } = error as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  const out: CanonicalError = { code, message, retryable: retryable === true };
  if (typeof next_action === 'string') out.next_action = next_action;
  if (status === 401 && code === 'SESSION_INVALID') out.next_action = 'LOGIN';
  const cleaned = cleanFields(fields);
  if (cleaned?.length) out.fields = cleaned;
  return out;
}

/**
 * FEAT-IMP-01 D10: canonical envelope with meta.correlation_id for every error on /raw-imports,
 * including guard rejections. A non-HTTP error becomes 500 INTERNAL_ERROR without its detail. A
 * plain Nest HttpException keeps a 4xx status as HTTP_ERROR, never its free-text message; its 5xx
 * becomes the retryable 503 SERVICE_UNAVAILABLE. Written with `res.end`, so no ETag (A2 D12).
 */
@Catch()
export class RawImportsExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const correlation_id =
      http.getRequest<Request & { correlationId?: string }>()?.correlationId ??
      normalizeCorrelationId();
    const send = (status: number, error: CanonicalError) =>
      res
        .status(status)
        .setHeader('Content-Type', 'application/json; charset=utf-8')
        .setHeader('Cache-Control', 'private, no-store')
        .end(JSON.stringify({ error, meta: { correlation_id } }));
    if (!(exception instanceof HttpException)) {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Raw import request failed',
          correlationId: UUID.test(correlation_id) ? correlation_id : `withheld:${randomUUID()}`,
          metadata: {
            error: exception instanceof Error ? exception.constructor.name : typeof exception,
          },
        })
      );
      return send(HttpStatus.INTERNAL_SERVER_ERROR, {
        code: 'INTERNAL_ERROR',
        message: 'Đã xảy ra lỗi, vui lòng thử lại',
        retryable: true,
      });
    }
    const status = exception.getStatus();
    const error = canonicalError(status, exception.getResponse());
    if (error) return send(status, error);
    return status >= 500
      ? send(503, {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Dịch vụ tạm thời gián đoạn',
          retryable: true,
        })
      : send(status, { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false });
  }
}
