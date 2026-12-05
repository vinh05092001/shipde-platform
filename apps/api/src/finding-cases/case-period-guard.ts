import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { hasBody } from './finding-case-guard';

/**
 * The case period routes as Express matches them: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, finding id, `/case/periods`, optional `/period`, rest.
 */
const PERIODS_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/findings\/)([^/?#]+)(\/case\/periods)(\/[^/?#]+)?(\/?(?:[?#].*)?)$/is;
/** The routed pathname (no query). */
const PERIODS_PATH = /^\/api\/v1\/findings\/[^/]+\/case\/periods(?:\/[^/]+)?\/?$/i;
/** Decodes cleanly and is neither a UUID nor a `YYYY-MM` period. */
const UNKNOWN = 'invalid';
const METHODS = new Set(['GET', 'HEAD', 'PUT']);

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
 * FEAT-CAS-04 D8: Express decodes `:id` and `:period` before Nest runs, and an undecodable segment
 * (`%FF`) would become its own 400 quoting the value. Such a segment becomes a fixed unknown value,
 * so the request still passes the session guards (401/403 first) and the service then answers the
 * canonical 404 (id) or 400 (period). The raw value is not kept.
 */
export function rewritePeriodsPath(url: string): string {
  const m = PERIODS_TARGET.exec(url);
  if (!m) return url;
  const id = decodable(m[2]) ? m[2] : UNKNOWN;
  const period = m[4] === undefined || decodable(m[4]) ? (m[4] ?? '') : `/${UNKNOWN}`;
  return `${m[1]}${id}${m[3]}${period}${m[5]}`;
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
        message: 'Yêu cầu kỳ của hồ sơ không nhận nội dung',
        retryable: false,
        fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

/**
 * Registered in `applyBodyParsers` before the global JSON parser. Both period operations take no
 * body (D8): the period is in the path, so a body is answered 400 without being read and no parser
 * error page, 413 or 415 exists.
 */
export function registerCasePeriodGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function casePeriodGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewritePeriodsPath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!METHODS.has(req.method ?? '') || !PERIODS_PATH.test(pathname)) return next();
    if (hasBody(req.headers)) return refuseBody(req, res);
    next();
  });
}
