import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The duplicate deduction read as Express matches it: optional absolute-form origin,
 * case-insensitive, optional trailing slash. Groups: prefix, import id, the rest of the target.
 */
const REVIEW_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-statements\/imports\/)([^/?#]+)(\/duplicate-deductions\/?(?:[?#].*)?)$/is;
const REVIEW_PATH = /^\/api\/v1\/carrier-statements\/imports\/[^/]+\/duplicate-deductions\/?$/i;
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

/** D7: an undecodable import id (`%FF`) becomes a fixed unknown id instead of Express's own 400. */
export function rewriteDeductionPath(url: string): string {
  const m = REVIEW_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`, ...). */
export function hasBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * D7: registered in `applyBodyParsers` before the routes and the global JSON parser. The path
 * rewrite lets the request reach the guards (401/403 first) and then the canonical 404. The read
 * takes no body: a GET body is answered with the canonical 400 without being read (no 413/415).
 */
export function registerDuplicateDeductionGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function duplicateDeductionGuard(
    req: GuardRequest,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.url) req.url = rewriteDeductionPath(req.url);
    const pathname = (req.url ?? '').split('?')[0].replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '');
    if (req.method !== 'GET' || !REVIEW_PATH.test(pathname) || !hasBody(req.headers)) {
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
          message: 'Yêu cầu rà soát khấu trừ không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
