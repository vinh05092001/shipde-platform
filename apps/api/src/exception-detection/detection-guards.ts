import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The detection route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, shipment id, `/exception-detection` plus the rest.
 */
const TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipments\/)([^/?#]+)(\/exception-detection\/?(?:[?#].*)?)$/is;
const PATH = /^\/api\/v1\/shipments\/[^/]+\/exception-detection\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its audited 404. */
const UNKNOWN = 'invalid';

type GuardRequest = IncomingMessage & { path?: string };
type App = { use: (...args: any[]) => unknown };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D7: Express would answer an undecodable `:id` (`%FF`) with its own 400 quoting the value. Such a
 * segment becomes a fixed unknown id, so the request passes the session guards (401/403 first) and
 * then gets the canonical audited 404. The raw value is never kept.
 */
export function rewriteDetectionPath(url: string): string {
  const m = TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`, ...). */
export function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * Registered in `applyBodyParsers` before any reader and the global JSON parser. The path rewrite
 * applies to every method; a POST with any body is answered with the canonical 400 without being
 * read (so malformed or oversized JSON never reaches a parser), every other request passes.
 */
export function registerDetectionGuards(app: App): void {
  app.use(function detectionGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteDetectionPath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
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
          message: 'Yêu cầu phát hiện ngoại lệ không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
