import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { parseStatementBody } from '../carrier-statements/statement-body-parser';

/**
 * The two write routes as Express matches them: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, path id, the rest of the target.
 */
const ROUTES = [
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-statement-lines\/)([^/?#]+)(\/matches\/?(?:[?#].*)?)$/is,
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-statement-line-matches\/)([^/?#]+)(\/unlink\/?(?:[?#].*)?)$/is,
];
/** Decodes cleanly and is not a UUID, so the controller answers its canonical 404. */
const UNKNOWN = 'invalid';
/** A reason of 500 code points is at most 2 KB of UTF-8, 6 KB JSON-escaped. */
export const MATCH_BODY_LIMIT = 16 * 1024;

/** The refusal the reader recorded for the controller to answer after the guards (D2, D8). */
const BODY_ERROR = Symbol('manualMatchBodyError');

type BodyStatus = 400 | 413;
type BodyRequest = IncomingMessage & { body?: unknown; [BODY_ERROR]?: BodyStatus };

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/** The route the target names, with an undecodable id (`%FF`) replaced by a fixed unknown value. */
export function matchRoute(url: string): string | null {
  for (const route of ROUTES) {
    const m = route.exec(url);
    if (m) return decodable(m[2]) ? url : `${m[1]}${UNKNOWN}${m[3]}`;
  }
  return null;
}

/**
 * Answers the recorded body refusal, if any, with the canonical 400/413 envelope and returns true.
 * The controller calls it after the guards, the shop check and the path id (D2). The submitted text
 * is never echoed: the parser's own message can quote it.
 */
export function answerBodyError(req: object, res: ServerResponse): boolean {
  const status = (req as BodyRequest)[BODY_ERROR];
  if (status === undefined) return false;
  const header = (req as BodyRequest).headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(header) ? header[0] : header);
  const tooLarge = status === 413;
  const body = JSON.stringify({
    error: {
      code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message: 'Nội dung yêu cầu không hợp lệ',
      retryable: false,
      fields: [{ field: 'body', code: tooLarge ? 'TOO_LONG' : 'INVALID_JSON' }],
    },
    meta: { correlation_id: correlationId },
  });
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(body);
  return true;
}

/**
 * FEAT-MAT-03 D8: route-scoped reader for the link and unlink POSTs, registered in
 * `applyBodyParsers` before the global JSON parser, which it bypasses by consuming the request.
 * It rewrites an undecodable path id (Express would answer its own 400). A malformed,
 * duplicate-key or oversized body is never answered here: the 400/413 is recorded on the request
 * and answered by the controller after the guards, the shop check and the path id (D2). The body
 * headers are dropped and `req.body` cleared, so the global parser (which ignores `_body`) never
 * reads or judges the body either; an oversized body is drained unread.
 */
export function registerManualMatchBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function manualMatchJsonParser(req: BodyRequest, _res: ServerResponse, next: () => void) {
    const target = req.method === 'POST' && req.url ? matchRoute(req.url) : null;
    if (target === null) return next();
    req.url = target;
    let done = false;
    const pass = (status?: BodyStatus) => {
      done = true;
      if (status !== undefined) {
        req[BODY_ERROR] = status;
        req.body = undefined;
        delete req.headers['content-length'];
        delete req.headers['transfer-encoding'];
      }
      next();
    };
    // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
    const declared = req.headers['content-length'];
    if (
      declared !== undefined &&
      /^[0-9]+$/.test(declared) &&
      Number(declared) > MATCH_BODY_LIMIT
    ) {
      req.resume();
      return pass(413);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size <= MATCH_BODY_LIMIT) return void chunks.push(chunk);
      chunks.length = 0;
      pass(413);
    });
    req.on('end', () => {
      if (done) return;
      try {
        req.body = parseStatementBody(req.headers['content-type'], Buffer.concat(chunks));
      } catch {
        return pass(400);
      }
      pass();
    });
    req.on('error', () => {
      if (!done) pass(400);
    });
  });
}
