import { ArgumentsHost, Catch, HttpException, HttpStatus } from '@nestjs/common';
import type { ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, formatStructuredLog, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import {
  bodyParserRejection,
  logCorrelation,
  OrderErrorFilter,
} from '../orders/order-error.filter';

/** Express routes case-insensitively, so /api/v1/Orders and /api/v1/orders/?x=1 both match. */
const ORDERS_PATH = /^\/api\/v1\/orders(?:[/?#]|$)/i;

/** Fixed, client-safe text per status for errors that carry no canonical payload. */
const GENERIC: Record<number, { code: string; message: string }> = {
  400: { code: 'VALIDATION_ERROR', message: 'Dữ liệu gửi lên không hợp lệ' },
  401: { code: 'UNAUTHENTICATED', message: 'Vui lòng đăng nhập để tiếp tục' },
  403: { code: 'FORBIDDEN', message: 'Không có quyền thực hiện thao tác này' },
  404: { code: 'NOT_FOUND', message: 'Không tìm thấy tài nguyên' },
  405: { code: 'METHOD_NOT_ALLOWED', message: 'Phương thức không được hỗ trợ' },
  413: { code: 'PAYLOAD_TOO_LARGE', message: 'Body vượt quá dung lượng cho phép' },
  415: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Body phải là JSON UTF-8' },
  429: { code: 'RATE_LIMITED', message: 'Quá nhiều yêu cầu. Vui lòng thử lại sau.' },
  500: { code: 'INTERNAL_ERROR', message: 'Hệ thống đang gặp sự cố, vui lòng thử lại' },
};

function isCanonicalPayload(payload: unknown): payload is { error: Record<string, unknown> } {
  const error = (payload as { error?: unknown } | null)?.error;
  return (
    !!error &&
    typeof error === 'object' &&
    !Array.isArray(error) &&
    typeof (error as { code?: unknown }).code === 'string' &&
    typeof (error as { message?: unknown }).message === 'string'
  );
}

/**
 * App-wide last-resort filter (leak-scrape P2-2 / P1-c). Controller and method filters still take
 * precedence. Canonical `{error:{code,...}}` payloads pass through unchanged; every other error is
 * rebuilt from its status, so parser or framework text ("JSON Parse error…", "Cannot GET /x") never
 * reaches the client. Malformed JSON and runtime type errors from badly shaped input become a
 * canonical 400; anything else is a generic 500 that carries only the correlation id, with the error
 * class and stack frames (not its message, which can echo request data) in the log.
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly orders = new OrderErrorFilter();

  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() !== 'http') throw exception;
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { correlationId?: string }>();
    const res = ctx.getResponse<Response>();
    if (ORDERS_PATH.test(req?.originalUrl ?? req?.url ?? '')) {
      return this.orders.catch(exception, host);
    }
    if (res.headersSent) return;

    let correlationId = req.correlationId;
    if (!correlationId) {
      correlationId = normalizeCorrelationId();
      res.setHeader(CORRELATION_ID_HEADER, correlationId);
    }
    const send = (status: number, body: unknown) =>
      res
        .status(status)
        .setHeader('Content-Type', 'application/json; charset=utf-8')
        .setHeader('Cache-Control', 'no-store')
        .end(JSON.stringify(body));
    const generic = (status: number, retryable = false) => {
      const known = GENERIC[status] ?? { code: 'HTTP_ERROR', message: 'Yêu cầu không được xử lý' };
      return send(status, {
        error: { ...known, retryable },
        meta: { correlation_id: correlationId },
      });
    };

    if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', exception.retryAfterSeconds.toString());
    }
    const known = exception instanceof HttpException ? exception : bodyParserRejection(exception);
    if (known) {
      const status = known.getStatus();
      const payload = known.getResponse();
      if (isCanonicalPayload(payload)) return send(status, payload);
      if (status >= 500) return this.internal(exception, correlationId, generic);
      return generic(status, status === 429);
    }
    if (exception instanceof TypeError) {
      this.log('warn', 'Request rejected: input of an unexpected type', exception, correlationId);
      return generic(HttpStatus.BAD_REQUEST);
    }
    return this.internal(exception, correlationId, generic);
  }

  private internal(
    exception: unknown,
    correlationId: string,
    generic: (status: number, retryable?: boolean) => unknown
  ) {
    this.log('error', 'Unhandled request error', exception, correlationId);
    return generic(HttpStatus.INTERNAL_SERVER_ERROR, true);
  }

  private log(level: 'warn' | 'error', message: string, exception: unknown, correlationId: string) {
    const frames =
      exception instanceof Error && typeof exception.stack === 'string'
        ? exception.stack
            .split('\n')
            .filter((line) => line.trimStart().startsWith('at '))
            .slice(0, 10)
            .map((line) => line.trim())
        : undefined;
    const line = formatStructuredLog({
      level,
      service: 'api',
      message,
      correlationId: logCorrelation(correlationId),
      metadata: {
        error: exception instanceof Error ? exception.constructor.name : typeof exception,
        ...(frames && { stack: frames }),
      },
    });
    if (level === 'error') console.error(line);
    else console.warn(line);
  }
}
