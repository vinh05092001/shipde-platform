import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { parseCaseMoneyBody } from './case-money';

/**
 * The case routes as Express matches them: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, finding id, `/case` or `/case/money` plus the rest.
 */
const CASE_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/findings\/)([^/?#]+)(\/case(?:\/money)?\/?(?:[?#].*)?)$/is;
/** The routed pathnames (no query). */
const CASE_PATH = /^\/api\/v1\/findings\/[^/]+\/case\/?$/i;
const MONEY_PATH = /^\/api\/v1\/findings\/[^/]+\/case\/money\/?$/i;
/** Three integer amounts fit many times over (FEAT-CAS-02 D4). */
export const CASE_MONEY_BODY_LIMIT = 1024;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

type GuardRequest = IncomingMessage & { path?: string; body?: unknown; _body?: boolean };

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

const BODY_ERRORS = {
  NOT_ALLOWED: [
    400,
    'VALIDATION_ERROR',
    'Yêu cầu hồ sơ phát hiện không nhận nội dung',
    'Bỏ nội dung yêu cầu',
  ],
  INVALID_JSON: [400, 'VALIDATION_ERROR', 'Nội dung yêu cầu không hợp lệ', 'Cần JSON hợp lệ'],
  TOO_LONG: [413, 'PAYLOAD_TOO_LARGE', 'Nội dung yêu cầu quá lớn', 'Nội dung quá dài'],
} as const;

/** The canonical envelope for a refused body. The submitted text is never echoed. */
function refuseBody(req: GuardRequest, res: ServerResponse, reason: keyof typeof BODY_ERRORS) {
  req.resume();
  const [status, code, message, hint] = BODY_ERRORS[reason];
  const raw = req.headers[CORRELATION_ID_HEADER];
  const correlationId = normalizeCorrelationId(Array.isArray(raw) ? raw[0] : raw);
  res.writeHead(status, {
    [CORRELATION_ID_HEADER]: correlationId,
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(
    JSON.stringify({
      error: {
        code,
        message,
        retryable: false,
        fields: [{ field: 'body', code: reason, message: hint }],
      },
      meta: { correlation_id: correlationId },
    })
  );
}

/**
 * FEAT-CAS-02 D4: reads the money body (at most CASE_MONEY_BODY_LIMIT bytes) and parses it
 * strictly; a malformed or oversized body gets the canonical 400/413 before the global parser.
 */
function readMoneyBody(req: GuardRequest, res: ServerResponse, next: () => void) {
  const declared = req.headers['content-length'];
  if (declared !== undefined && /^\d+$/.test(declared) && Number(declared) > CASE_MONEY_BODY_LIMIT)
    return refuseBody(req, res, 'TOO_LONG');
  const chunks: Buffer[] = [];
  let size = 0;
  let done = false;
  req.on('data', (chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size <= CASE_MONEY_BODY_LIMIT) return void chunks.push(chunk);
    done = true;
    chunks.length = 0;
    refuseBody(req, res, 'TOO_LONG');
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    try {
      req.body = parseCaseMoneyBody(req.headers['content-type'], Buffer.concat(chunks));
      req._body = true; // the global JSON parser must not read the consumed stream again
    } catch {
      return refuseBody(req, res, 'INVALID_JSON');
    }
    next();
  });
  req.on('error', () => {
    if (done) return;
    done = true;
    refuseBody(req, res, 'INVALID_JSON');
  });
}

/**
 * Registered in `applyBodyParsers` before the global JSON parser. Open and read take no body (D8):
 * a body is answered 400 without being read. The money update (FEAT-CAS-02) reads its own body.
 */
export function registerFindingCaseGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function findingCaseGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteCasePath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    const method = req.method;
    if (method === 'PATCH' && MONEY_PATH.test(pathname)) return readMoneyBody(req, res, next);
    if ((method !== 'GET' && method !== 'POST') || !CASE_PATH.test(pathname)) return next();
    if (hasBody(req.headers)) return refuseBody(req, res, 'NOT_ALLOWED');
    next();
  });
}
