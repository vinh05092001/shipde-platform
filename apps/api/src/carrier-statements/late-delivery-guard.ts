import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The late-delivery check route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, import id, `/late-delivery-findings` plus the rest of the target.
 */
const TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-statements\/imports\/)([^/?#]+)(\/late-delivery-findings\/?(?:[?#].*)?)$/is;
const PATH = /^\/api\/v1\/carrier-statements\/imports\/[^/]+\/late-delivery-findings\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

type GuardRequest = IncomingMessage & { path?: string };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/** An undecodable import id (`%FF`) becomes a fixed unknown id instead of Express's own 400. */
export function rewriteLateDeliveryPath(url: string): string {
  const m = TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`), is a body. */
function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * FEAT-AUD-06 D10: registered in `applyBodyParsers` before the global JSON parser. It rewrites an
 * undecodable import id (the raw value is never kept), and answers a late-delivery check request that carries
 * a body with the canonical 400 without reading it (so no parser error page, 413 or 415).
 */
export function registerLateDeliveryGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function lateDeliveryGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteLateDeliveryPath(req.url);
    const pathname = (req.url ?? '').replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0];
    if (req.method !== 'POST' || !PATH.test(pathname) || !hasBody(req.headers)) return next();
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
          message: 'Yêu cầu kiểm tra giao trễ không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
