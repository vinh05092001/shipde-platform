import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The exact-match route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, import id, `/exact-matches` plus the rest of the target.
 */
const MATCH_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/bank-statements\/imports\/)([^/?#]+)(\/exact-matches\/?(?:[?#].*)?)$/is;
const MATCH_PATH = /^\/api\/v1\/bank-statements\/imports\/[^/]+\/exact-matches\/?$/i;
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

/**
 * D10, as FEAT-TRK-04 D6: Express decodes `:import_id` before Nest runs, and an undecodable segment
 * (`%FF`) would become Express's own 400 outside the canonical envelope. Such a segment is replaced
 * by a fixed unknown value, so the guards still answer 401/403 first and the service then gives the
 * canonical 404. The raw value is never kept.
 */
export function rewriteExactMatchPath(url: string): string {
  const m = MATCH_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * A request carries a body when it declares any transfer coding or a Content-Length that is not a
 * decimal zero (`0`, `00`, ...). A length that is not all digits counts as a body too.
 */
export function hasBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * Registered in `applyBodyParsers` before every route-scoped reader and the global JSON parser.
 * Rewrites an undecodable import id, then answers any body on the body-free exact-match command
 * with the canonical 400 (never read, so no parser error page, 413 or 415).
 */
export function registerExactMatchRouteGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function exactMatchRouteGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteExactMatchPath(req.url);
    const pathname = (req.url ?? '').split('?')[0].replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '');
    if (req.method !== 'POST' || !MATCH_PATH.test(pathname)) return next();
    if (!hasBody(req.headers)) {
      // A decimal-zero length (`00`) is body-free (D10): drop it so no later parser reads a body.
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
          message: 'Lệnh khớp tham chiếu không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
