import { capabilityErrorFields } from '../auth/shop-entitlement';
import { CanonicalApiException } from '../auth/auth.service';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';

type Field = { field: string; code: string; message?: string };

/**
 * A field error is rebuilt from the documented keys only (field, code, message), so a `value` or
 * any other key carrying submitted input is never echoed. A malformed entry is dropped.
 */
function field(f: unknown): Field[] {
  const v = f as Partial<Record<keyof Field, unknown>> | null;
  if (!v || typeof v !== 'object' || typeof v.field !== 'string' || typeof v.code !== 'string')
    return [];
  if (v.message !== undefined && typeof v.message !== 'string') return [];
  return [
    {
      field: v.field,
      code: v.code,
      ...(typeof v.message === 'string' && { message: v.message }),
    },
  ];
}

const GENERIC = { code: 'HTTP_ERROR', message: 'Yêu cầu không hợp lệ', retryable: false };

/**
 * A canonical error passes through only when code and message are strings and retryable a boolean;
 * validation `fields` and `next_action` follow when well formed. Anything else is generic.
 */
function canonical(exception: HttpException) {
  const payload = exception.getResponse() as { error?: Record<string, unknown> } | string;
  const e = typeof payload === 'object' && payload ? payload.error : undefined;
  if (
    !e ||
    typeof e !== 'object' ||
    typeof e.code !== 'string' ||
    typeof e.message !== 'string' ||
    typeof e.retryable !== 'boolean'
  )
    return GENERIC;
  return {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    ...capabilityErrorFields(e.code, e.capability),
    ...(e.code === 'QUOTE_CHANGED' &&
      exception instanceof CanonicalApiException && {
        quote: exception.extra?.quote,
      }),
    ...(typeof e.next_action === 'string' && { next_action: e.next_action }),
    ...(Array.isArray(e.fields) && { fields: e.fields.flatMap(field) }),
  };
}

const IDENTIFIER = /^[A-Za-z_$][\w$]{0,63}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The correlation ID as written to logs: a client may send any text (a phone number, say), so only
 * a UUID is logged verbatim; anything else is `withheld:<fresh UUID>`, never the value or a hash.
 */
export function logCorrelationId(id: unknown): string {
  return typeof id === 'string' && UUID.test(id) ? id : `withheld:${randomUUID()}`;
}

/**
 * The class name of a thrown Error, read from its prototype so an own `constructor` property on the
 * thrown value cannot supply it; never the writable instance `name`. Non-errors log their typeof.
 */
export function className(exception: unknown): string {
  if (!(exception instanceof Error)) return exception === null ? 'null' : typeof exception;
  try {
    const proto: unknown = Object.getPrototypeOf(exception);
    const name: unknown = (proto as { constructor?: { name?: unknown } } | null)?.constructor?.name;
    return typeof name === 'string' && IDENTIFIER.test(name) ? name : 'Error';
  } catch {
    return 'Error';
  }
}

/**
 * Canonical envelope for /shipping-options/live-quotes. Catches everything: canonical HTTP errors
 * pass through, other HTTP errors keep their status under a generic code, and anything else is a
 * 500 INTERNAL_ERROR without detail. meta.correlation_id always matches the response header.
 */
@Catch()
export class QuotesErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    let correlation_id = req.correlationId;
    if (!correlation_id) {
      correlation_id = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    }
    res.setHeader('Cache-Control', 'no-store');
    const meta = { correlation_id };
    if (exception instanceof HttpException) {
      return res.status(exception.getStatus()).json({ error: canonical(exception), meta });
    }
    // Production runs Nest with logger: false, so log directly; only the class name, never the
    // message or the writable `name`, which may carry request data.
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'live quote failed',
        correlationId: logCorrelationId(correlation_id),
        metadata: { error: className(exception) },
      })
    );
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Không thể báo giá lúc này', retryable: true },
      meta,
    });
  }
}
