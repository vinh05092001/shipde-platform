import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/** The FEAT-MAT-01 match read as Express matches it (case-insensitive, optional trailing slash). */
const MATCH_PATH = /^\/api\/v1\/waybill-matches\/?$/i;
/** The FEAT-MAT-04 processing status read, matched the same way. */
const STATUS_PATH = /^\/api\/v1\/waybill-processing-statuses\/?$/i;

/** Set on a processing status request whose body was drained unread (FEAT-MAT-04 D6). */
export const WAYBILL_BODY_REJECTED = Symbol('waybillBodyRejected');

type BodyRequest = IncomingMessage & { path?: string; [WAYBILL_BODY_REJECTED]?: boolean };

/** The canonical 400 for a body sent to a body-free waybill read. */
export const BODY_NOT_ALLOWED = {
  code: 'VALIDATION_ERROR',
  message: 'Yêu cầu tra cứu vận đơn không nhận nội dung',
  field: { field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' },
} as const;

export function hasRejectedBody(req: object): boolean {
  return (req as BodyRequest)[WAYBILL_BODY_REJECTED] === true;
}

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
 * D7 (FEAT-MAT-01): the match read takes no body. Registered in `applyBodyParsers` before the
 * global JSON parser, it answers any GET body on the match route with the canonical 400 (never
 * read, so no 413/415 and no parser error page).
 *
 * D6 (FEAT-MAT-04): a body on the processing status read is drained unread and only marked; its
 * body headers are dropped so no later parser reads it. The controller raises the same 400 after
 * the session, permission and shop checks, so 401/403 still come first (AC-MAT-04-05).
 * Every other request is left untouched.
 */
export function registerWaybillMatchBodyGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function waybillMatchBodyGuard(req: BodyRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || !hasBody(req.headers)) return next();
    if (STATUS_PATH.test(pathname)) {
      req.resume();
      req[WAYBILL_BODY_REJECTED] = true;
      delete req.headers['content-length'];
      delete req.headers['transfer-encoding'];
      return next();
    }
    if (!MATCH_PATH.test(pathname)) return next();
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
          code: BODY_NOT_ALLOWED.code,
          message: BODY_NOT_ALLOWED.message,
          retryable: false,
          fields: [BODY_NOT_ALLOWED.field],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
