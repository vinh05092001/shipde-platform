import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The usage statement route as Express matches it: case-insensitive, optional trailing slash. */
const USAGE_PATH = /^\/api\/v1\/billing\/usage-statement\/?$/i;

type BodyRequest = IncomingMessage & { path?: string };

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`, ...), is a body. */
function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * FEAT-BIL-02 D8, registered in `applyBodyParsers` before the global JSON parser: the usage
 * statement read takes no body. One is answered with the canonical 400 without being read, so the
 * parser never answers 413/415 or its own error page; every other request passes untouched.
 */
export function registerUsageRequestGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function usageRequestGuard(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!USAGE_PATH.test(pathname) || !hasBody(req.headers)) return next();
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
          message: 'Yêu cầu xem bảng kê phí sử dụng không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
