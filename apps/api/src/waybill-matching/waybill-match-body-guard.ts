import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The body-free waybill reads as Express matches them (case-insensitive, optional trailing slash):
 * the FEAT-MAT-01 match and the FEAT-MAT-04 processing status.
 */
const MATCH_PATH = /^\/api\/v1\/waybill-(?:matches|processing-statuses)\/?$/i;

type BodyRequest = IncomingMessage & { path?: string };

/**
 * A request carries a body when it declares any transfer coding or a Content-Length that is not a
 * decimal zero (`0`, `00`, ...). A length that is not all digits is refused as a body too.
 */
function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * D7: the match read takes no body. Registered in `applyBodyParsers` before the global JSON parser,
 * it answers any GET body on the route with the canonical 400 (never read, so no 413/415 and no
 * parser error page) and leaves every other request untouched.
 */
export function registerWaybillMatchBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function waybillMatchBodyGuard(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || !MATCH_PATH.test(pathname) || !hasBody(req.headers)) return next();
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
          message: 'Yêu cầu tra cứu vận đơn không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
