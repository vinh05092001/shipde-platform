import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { carriesBody } from '../carrier-statements/statement-reads-guard';

/**
 * The one-import and lines reads as Express matches them: optional absolute-form origin,
 * case-insensitive, optional trailing slash. Groups: prefix, import id, optional `/lines` plus the
 * rest of the target. The exact-match command keeps its own guard.
 */
const ID_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/bank-statements\/imports\/)([^/?#]+)((?:\/lines)?\/?(?:[?#].*)?)$/is;
const READ_PATH = /^\/api\/v1\/bank-statements\/imports(?:\/[^/]+(?:\/lines)?)?\/?$/i;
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
export function rewriteBankReadPath(url: string): string {
  const m = ID_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/**
 * FEAT-IMP-05 D17, registered in `applyBodyParsers` before the global JSON parser: Express would
 * answer an undecodable `:import_id` with its own 400, so it is rewritten and reaches the session
 * guards (401/403 first) and then the canonical 404. The reads take no body: a GET or HEAD with one
 * gets the canonical 400 without being read (no parser error page, no 413/415).
 */
export function registerBankStatementReadsGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function bankStatementReadsGuard(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.url) req.url = rewriteBankReadPath(req.url);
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
          message: 'Yêu cầu xem sao kê ngân hàng không nhận nội dung',
          retryable: false,
          fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
        },
        meta: { correlation_id: correlationId },
      })
    );
  });
}
