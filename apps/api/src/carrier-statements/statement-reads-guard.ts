import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The one-import and lines reads as Express matches them: optional absolute-form origin,
 * case-insensitive, optional trailing slash. Groups: prefix, import id, optional `/lines` plus the
 * rest of the target. Other sub-routes (`/validation`, `/weight-findings`) keep their own guards.
 */
const ID_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-statements\/imports\/)([^/?#]+)((?:\/lines)?\/?(?:[?#].*)?)$/is;
const READ_PATH = /^\/api\/v1\/carrier-statements\/imports(?:\/[^/]+(?:\/lines)?)?\/?$/i;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/** An undecodable import id (`%FF`) becomes a fixed unknown id; the raw value is never kept. */
export function rewriteStatementReadPath(url: string): string {
  const m = ID_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`), is a body. */
export function carriesBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * FEAT-IMP-04 D20, registered in `applyBodyParsers` before the global JSON parser: Express would
 * answer an undecodable `:import_id` with its own 400, so it is rewritten and reaches the session
 * guards (401/403 first) and then the canonical 404. The reads take no body: a GET or HEAD with one
 * gets the canonical 400 without being read (no parser error page, no 413/415).
 */
export function registerStatementReadsGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function statementReadsGuard(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.url) req.url = rewriteStatementReadPath(req.url);
    const pathname = (req.url ?? '').replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0];
    if (!READ_PATH.test(pathname) || !carriesBody(req.headers)) return next();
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
          message: 'Yêu cầu xem bảng kê không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
