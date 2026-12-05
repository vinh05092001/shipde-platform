import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The validation reads (A1 report, A2 issue lines) as Express matches them: optional absolute-form
 * origin, case-insensitive, optional trailing slash. Groups: prefix, import id, `/validation` (or
 * `/validation/issues`) plus the rest of the target.
 */
const VALIDATION_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-statements\/imports\/)([^/?#]+)(\/validation(?:\/issues)?\/?(?:[?#].*)?)$/is;
const VALIDATION_PATH =
  /^\/api\/v1\/carrier-statements\/imports\/[^/]+\/validation(?:\/issues)?\/?$/i;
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

/** An undecodable import id (`%FF`) becomes a fixed unknown id; the raw value is never kept. */
export function rewriteValidationPath(url: string): string {
  const m = VALIDATION_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`), is a body. */
export function hasRequestBody(headers: IncomingMessage['headers']): boolean {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * FEAT-IMP-02 D5, registered in `applyBodyParsers` before the global JSON parser: Express would
 * answer an undecodable `:import_id` with its own 400, so it is rewritten and reaches the session
 * guards (401/403 first) and then the canonical 404. The read takes no body: a GET with one gets
 * the canonical 400 without being read (no parser error page, no 413/415).
 */
export function registerStatementReadGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function statementReadGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteValidationPath(req.url);
    const pathname = (req.url ?? '').replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split('?')[0];
    if (req.method !== 'GET' || !VALIDATION_PATH.test(pathname) || !hasRequestBody(req.headers)) {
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
          message: 'Yêu cầu xem kết quả kiểm tra không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
