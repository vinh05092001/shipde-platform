import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

type Field = { field: string; code: string; message?: string };

function isField(f: unknown): f is Field {
  const v = f as Partial<Record<keyof Field, unknown>> | null;
  return (
    !!v &&
    typeof v.field === 'string' &&
    typeof v.code === 'string' &&
    (v.message === undefined || typeof v.message === 'string')
  );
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
    ...(typeof e.next_action === 'string' && { next_action: e.next_action }),
    ...(Array.isArray(e.fields) && { fields: e.fields.filter(isField) }),
  };
}

const IDENTIFIER = /^[A-Za-z_$][\w$]{0,63}$/;

/** The constructor's name, and only when it is a plain identifier; never the instance's `name`. */
function className(exception: unknown): string {
  const name: unknown = (exception as object | null | undefined)?.constructor?.name;
  return typeof name === 'string' && IDENTIFIER.test(name) ? name : 'unknown';
}

/**
 * Canonical envelope for /shipping-options/live-quotes. Catches everything: canonical HTTP errors
 * pass through, other HTTP errors keep their status under a generic code, and anything else is a
 * 500 INTERNAL_ERROR without detail. meta.correlation_id always matches the response header.
 */
@Catch()
export class QuotesErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(QuotesErrorFilter.name);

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
    // Only the constructor's class name is logged; `name` is writable and may carry request data.
    this.logger.error(`live quote failed: ${className(exception)}`);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Không thể báo giá lúc này', retryable: true },
      meta,
    });
  }
}
