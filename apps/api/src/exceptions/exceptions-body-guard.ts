import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The list and detail routes as Express matches them. */
const WORKBOX_PATH = /^\/api\/v1\/exceptions(?:\/[^/]+)?\/?$/i;

type BodyRequest = IncomingMessage & { path?: string };

/** A request carries a body when it declares a non-zero length or any transfer coding. */
export function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  return headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
}

/**
 * D7: the workbox read takes no body. Registered in `applyBodyParsers` before the global JSON
 * parser, it answers any GET body with the canonical 400 (never read, so no 413/415 and no parser
 * error page) and leaves every other request untouched.
 */
export function registerExceptionsBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function exceptionsBodyGuard(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || !WORKBOX_PATH.test(pathname)) return next();
    if (!hasBody(req.headers)) {
      // Express decodes path parameters before guards. Keep an undecodable ID on the guarded route.
      if (pathname.includes('%')) {
        try {
          decodeURIComponent(pathname);
        } catch {
          req.url = req.url?.replace(pathname, '/api/v1/exceptions/invalid');
        }
      }
      return next();
    }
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
          message: 'Yêu cầu đọc hộp việc không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
