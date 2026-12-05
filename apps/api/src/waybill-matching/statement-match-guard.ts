import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';

/**
 * The statement match route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, import id, `/waybill-matches` plus the rest of the target.
 */
const TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-statements\/imports\/)([^/?#]+)(\/waybill-matches\/?(?:[?#].*)?)$/is;
const PATH = /^\/api\/v1\/carrier-statements\/imports\/[^/]+\/waybill-matches\/?$/i;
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

/** An undecodable import id (`%FF`) becomes a fixed unknown id instead of Express's own 400. */
export function rewriteStatementMatchPath(url: string): string {
  const m = TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

/** The refusal the guard recorded for the C1 read, answered by the controller after the guards. */
const BODY_REFUSED = Symbol('statementMatchLinesBodyRefused');

type GuardRequest = IncomingMessage & { body?: unknown; [BODY_REFUSED]?: true };

function refuse(res: ServerResponse, correlationId: string): void {
  res.writeHead(400, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(
    JSON.stringify({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Yêu cầu đối soát vận đơn không nhận nội dung',
        retryable: false,
        fields: [{ field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' }],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

function correlationOf(req: IncomingMessage): string {
  const raw = req.headers[CORRELATION_ID_HEADER];
  return normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
}

/**
 * FEAT-MAT-01 D21: answers a GET body the guard drained unread with the canonical 400 and returns
 * true. The controller calls it after the guards, the shop check and the path id (401/403 first).
 */
export function answerLinesBody(req: object, res: ServerResponse): boolean {
  const guarded = req as GuardRequest;
  if (!guarded[BODY_REFUSED]) return false;
  refuse(res, correlationOf(guarded));
  return true;
}

/** Any transfer coding, or a Content-Length that is not a decimal zero (`0`, `00`), is a body. */
function hasBody(headers: IncomingMessage['headers']) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] !== undefined) return true;
  if (length === undefined) return false;
  return !/^\d+$/.test(length) || Number(length) !== 0;
}

/**
 * FEAT-MAT-01 D13 and D21: registered in `applyBodyParsers` before the global JSON parser. It
 * rewrites an undecodable import id (the raw value is never kept), answers a statement match POST
 * that carries a body with the canonical 400 without reading it (so no parser error page, 413 or
 * 415), and drains a body on the per-line GET unread, dropping its body headers, so the controller
 * answers the recorded 400 after the session and permission guards.
 */
export function registerStatementMatchGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function statementMatchGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteStatementMatchPath(req.url);
    const pathname = (req.url ?? '').replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0];
    if (!PATH.test(pathname) || !hasBody(req.headers)) return next();
    if (req.method === 'GET' || req.method === 'HEAD') {
      req.resume();
      req[BODY_REFUSED] = true;
      req.body = undefined;
      delete req.headers['content-length'];
      delete req.headers['transfer-encoding'];
      return next();
    }
    if (req.method !== 'POST') return next();
    req.resume();
    refuse(res, correlationOf(req));
  });
}
