import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The metrics route as Express matches it: case-insensitive, optional trailing slash. */
const OUTCOMES_PATH = /^\/api\/v1\/reports\/exception-outcomes\/?$/i;

type BodyRequest = IncomingMessage & { path?: string };

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`, ...), is a body. */
export function hasBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * D7: the metrics read takes no body. Registered in `applyBodyParsers` before the global JSON parser,
 * it answers a GET body with the canonical 400 without reading it (so no 413/415 is reachable).
 */
export function registerExceptionOutcomesBodyGuard(app: {
  use: (...args: any[]) => unknown;
}): void {
  app.use(function exceptionOutcomesBodyGuard(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || !OUTCOMES_PATH.test(pathname) || !hasBody(req.headers))
      return next();
    req.resume();
    const raw = req.headers[CORRELATION_ID_HEADER];
    const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
    res.writeHead(400, {
      [CORRELATION_ID_HEADER]: correlationId,
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/json; charset=utf-8',
    });
    res.end(
      JSON.stringify({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Yêu cầu xem chỉ số không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
