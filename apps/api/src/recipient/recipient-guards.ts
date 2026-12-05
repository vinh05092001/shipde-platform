import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { registerRecipientActionParser } from './recipient-action-parser';

/**
 * The FEAT-RECIP-01 routes and the FEAT-RECIP-02 action route as Express matches them: optional absolute-form origin,
 * case-insensitive, optional trailing slash. Groups: prefix, path parameter, rest of the target.
 */
const TARGETS = [
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/shipments\/)([^/?#]+)(\/recipient-links\/?(?:[?#].*)?)$/is,
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/recipient-tracking\/)([^/?#]+)(\/?(?:[?#].*)?)$/is,
  // FEAT-RECIP-02: the action route.
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/recipient-tracking\/)([^/?#]+)(\/actions\/?(?:[?#].*)?)$/is,
];
/** Decodes cleanly and is neither a UUID nor a token shape, so the service answers its 404. */
const UNKNOWN = 'invalid';

/** The body-free routes and the methods that reach them (Express also serves HEAD with GET). */
const BODY_FREE: Array<[string[], RegExp]> = [
  [['POST'], /^\/api\/v1\/shipments\/[^/]+\/recipient-links\/?$/i],
  [['GET', 'HEAD'], /^\/api\/v1\/recipient-tracking\/[^/]+\/?$/i],
];

type Use = { use: (...args: any[]) => unknown };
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
 * D7: Express decodes path parameters before Nest runs, and an undecodable one (`%FF`) would become
 * its own non-canonical 400 that quotes the value. Such a segment becomes a fixed unknown value, so
 * the guards run first and the service answers the canonical 404. The raw value is never kept.
 */
export function rewriteRecipientPath(url: string): string {
  for (const target of TARGETS) {
    const m = target.exec(url);
    if (m) return decodable(m[2]) ? url : `${m[1]}${UNKNOWN}${m[3]}`;
  }
  return url;
}

/** Any transfer coding, or a Content-Length that is not a decimal zero, is a body. */
function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * Registered in `applyBodyParsers` before the routes and the global JSON parser: the path rewrite,
 * then the canonical 400 for any body sent to either body-free route (never read, so malformed JSON
 * never reaches the global parser's non-canonical error), then the strict FEAT-RECIP-02 action reader.
 */
export function registerRecipientGuards(app: Use): void {
  app.use(function recipientPathGuard(req: GuardRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteRecipientPath(req.url);
    next();
  });
  app.use(function recipientBodyGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    const route = BODY_FREE.some(
      ([methods, path]) => methods.includes(req.method ?? '') && path.test(pathname)
    );
    if (!route || !hasBody(req.headers)) return next();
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
          message: 'Yêu cầu này không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
  registerRecipientActionParser(app);
}
