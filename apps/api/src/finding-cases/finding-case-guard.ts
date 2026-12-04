import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The case route as Express matches it: optional absolute-form origin, case-insensitive, optional
 * trailing slash. Groups: prefix, finding id, `/case` plus the rest of the target.
 */
const CASE_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/findings\/)([^/?#]+)(\/case\/?(?:[?#].*)?)$/is;
/** The routed pathname (no query). */
const CASE_PATH = /^\/api\/v1\/findings\/[^/]+\/case\/?$/i;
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
 * D8: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would become its
 * own 400 quoting the value. Such a segment becomes a fixed unknown id, so the request still passes
 * the session guards (401/403 first) and then gets the canonical 404. The raw value is not kept.
 */
export function rewriteCasePath(url: string): string {
  const m = CASE_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * A request carries a body when it declares any transfer coding or a Content-Length that is not a
 * decimal zero (`0`, `00`, ...). A length that is not all digits is refused as a body too.
 */
export function hasBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

function refuseBody(req: GuardRequest, res: ServerResponse) {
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
        message: 'Yêu cầu hồ sơ phát hiện không nhận nội dung',
        retryable: false,
        fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

/**
 * Registered in `applyBodyParsers` before the global JSON parser. Both case operations take no
 * body (D8): a body is answered 400 without being read, so no parser error page, 413 or 415 exists.
 */
export function registerFindingCaseGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function findingCaseGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteCasePath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    const method = req.method;
    if ((method !== 'GET' && method !== 'POST') || !CASE_PATH.test(pathname)) return next();
    if (hasBody(req.headers)) return refuseBody(req, res);
    next();
  });
}
