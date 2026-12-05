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
 * D7: a body-free route (the tracking and label reads, FEAT-LBL-01; FEAT-AUD-01 reuses it for the
 * expected fee, FEAT-AUD-08 for the audit run create and read). Registered in `applyBodyParsers`
 * before the global JSON parser, it answers any body sent with `method` on `path` with the canonical
 * 400 (never read, so no 413/415 and no parser error page) and leaves every other request untouched.
 */
export function registerBodyFreeGuard(
  app: { use: (...args: any[]) => unknown },
  path: RegExp,
  message: string,
  method = 'GET'
): void {
  app.use(function bodyFreeGuard(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== method || !path.test(pathname) || !hasBody(req.headers)) return next();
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
          message,
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}

export function registerTrackingBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  registerBodyFreeGuard(app, TRACKING_PATH, 'Yêu cầu đọc vận đơn không nhận nội dung');
}
