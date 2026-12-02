import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The resolve route as Express matches it: case-insensitive, optional trailing slash. */
const RESOLVE_PATH = /^\/api\/v1\/tracking\/status-mappings\/resolve\/?$/i;

type BodyRequest = IncomingMessage & { path?: string };

/** A declared body of any size; `Content-Length: 0` carries nothing and is allowed. */
export function hasRequestBody(headers: IncomingMessage['headers']): boolean {
  if (headers['transfer-encoding'] !== undefined) return true;
  const length = headers['content-length'];
  return length !== undefined && length !== '0';
}

/**
 * The resolve route takes no body (D7). Registered before the global JSON parser, so a body on it
 * (malformed, oversized or otherwise) never reaches that parser's non-canonical error and is
 * rejected unread with the canonical 400 envelope, before authentication. Other routes pass.
 */
export function registerStatusResolveBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function trackingStatusResolveBodyGuard(
    req: BodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!RESOLVE_PATH.test(pathname) || !hasRequestBody(req.headers)) return next();
    req.resume();
    const raw = req.headers[CORRELATION_ID_HEADER];
    const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
    const body = JSON.stringify({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Yêu cầu tra cứu không nhận nội dung',
        retryable: false,
        fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Không gửi nội dung yêu cầu' }],
      },
      meta: { correlation_id: correlationId },
    });
    res.writeHead(400, {
      [CORRELATION_ID_HEADER]: correlationId,
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/json; charset=utf-8',
    });
    res.end(body);
  });
}
