import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The tracking routes (A1 timeline, A2 events page and waybill lookup) and the label (FEAT-LBL-01)
 * route as Express matches them: any case, optional `/`.
 */
const TRACKING_PATH =
  /^\/api\/v1\/(?:shipments\/[^/]+\/(?:tracking(?:\/events)?|label)|tracking\/waybills\/[^/]+)\/?$/i;

type BodyRequest = IncomingMessage & { path?: string };

/**
 * A request carries a body when it declares any transfer coding or a Content-Length that is not a
 * decimal zero (`0`, `00`, ...). A length that is not all digits is refused as a body too.
 */
export function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * D7: the tracking and label reads take no body. Registered in `applyBodyParsers` before the global JSON
 * parser, it answers any GET body with the canonical 400 (never read, so no 413/415 and no parser
 * error page) and leaves every other request untouched.
 */
export function registerTrackingBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function trackingBodyGuard(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || !TRACKING_PATH.test(pathname) || !hasBody(req.headers))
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
          message: 'Yêu cầu đọc vận đơn không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
