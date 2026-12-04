import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { hasBody } from '../bank-matches/exact-match-route-guard';

/**
 * The promotion route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, import id, `/promotion` plus the rest of the target.
 */
const PROMOTION_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/bank-statements\/imports\/)([^/?#]+)(\/promotion\/?(?:[?#].*)?)$/is;
const PROMOTION_PATH = /^\/api\/v1\/bank-statements\/imports\/[^/]+\/promotion\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

/** D18: an undecodable import id (`%FF`) becomes a fixed unknown id; the raw value is not kept. */
export function rewritePromotionPath(url: string): string {
  const m = PROMOTION_TARGET.exec(url);
  if (!m) return url;
  try {
    decodeURIComponent(m[2]);
    return url;
  } catch {
    return `${m[1]}${UNKNOWN}${m[3]}`;
  }
}

/**
 * D18, as FEAT-BNK-01 D10: registered in `applyBodyParsers` before every route-scoped reader and
 * the global JSON parser. Rewrites an undecodable import id, then answers any body on the body-free
 * promotion command with the canonical 400 without reading it (no parser error page, 413 or 415).
 */
export function registerBankPromotionRouteGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function bankPromotionRouteGuard(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.url) req.url = rewritePromotionPath(req.url);
    const pathname = (req.url ?? '').replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0];
    if (req.method !== 'POST' || !PROMOTION_PATH.test(pathname)) return next();
    if (!hasBody(req.headers)) {
      // A decimal-zero length (`00`) is body-free: drop it so no later parser reads a body.
      delete req.headers['content-length'];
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
          message: 'Lệnh chuyển sao kê không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
