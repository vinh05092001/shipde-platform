import type { IncomingMessage, ServerResponse } from 'node:http';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { parseCaseMoneyBody } from './case-money';

/**
 * The case routes as Express matches them: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, finding id, `/case`, `/case/money` or `/case/recoveries`
 * plus the rest.
 */
const CASE_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/findings\/)([^/?#]+)(\/case(?:\/money|\/recoveries)?\/?(?:[?#].*)?)$/is;
/** The routed pathnames (no query). */
const CASE_PATH = /^\/api\/v1\/findings\/[^/]+\/case\/?$/i;
const MONEY_PATH = /^\/api\/v1\/findings\/[^/]+\/case\/money\/?$/i;
/** FEAT-CAS-03 A2: the recovery installments of a case. */
const RECOVERIES_PATH = /^\/api\/v1\/findings\/[^/]+\/case\/recoveries\/?$/i;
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

/** Why the money body was refused; kept on the request until the route guards have run. */
export type MoneyBodyError = 'INVALID_JSON' | 'TOO_LONG';
type MoneyRequest = GuardRequest & { caseMoneyBodyError?: MoneyBodyError };

/**
 * FEAT-CAS-02 D4: "the body is validated after the route guards, so 401/403 come first". The
 * guard only records why a body was refused; the controller raises it after authorization with
 * the same canonical 400/413 envelope. The submitted text is never echoed.
 */
export function raiseMoneyBodyError(req: { caseMoneyBodyError?: MoneyBodyError }): void {
  const reason = req.caseMoneyBodyError;
  if (!reason) return;
  const [status, code, message, hint] = BODY_ERRORS[reason];
  throw new CanonicalApiException(status, code, message, false, undefined, [
    { field: 'body', code: reason, message: hint },
  ]);
}

/**
 * FEAT-CAS-02 D4: reads the money body (at most CASE_MONEY_BODY_LIMIT bytes) and parses it
 * strictly. A malformed or oversized body is not answered here: the reason is recorded on the
 * request (an oversized body is drained, never buffered, and its body headers are dropped so no later
 * parser reads it) and the request goes on to the guards.
 */
function readMoneyBody(req: MoneyRequest, next: () => void) {
  let done = false;
  const refuse = (reason: MoneyBodyError) => {
    done = true;
    req.caseMoneyBodyError = reason;
    req.body = undefined;
    req._body = true;
    // body-parser 2.4 ignores `_body`: while the stream is unfinished a later parser would still
    // read it (and answer 400/413/415 before the guards), so the request no longer declares a body.
    delete req.headers['content-length'];
    delete req.headers['transfer-encoding'];
    req.resume();
    next();
  };
  const declared = req.headers['content-length'];
  if (declared !== undefined && /^\d+$/.test(declared) && Number(declared) > CASE_MONEY_BODY_LIMIT)
    return refuse('TOO_LONG');
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size <= CASE_MONEY_BODY_LIMIT) return void chunks.push(chunk);
    chunks.length = 0;
    refuse('TOO_LONG');
  });
  req.on('end', () => {
    if (done) return;
    let body: unknown;
    try {
      body = parseCaseMoneyBody(req.headers['content-type'], Buffer.concat(chunks));
    } catch {
      return refuse('INVALID_JSON');
    }
    done = true;
    req.body = body;
    req._body = true; // the global JSON parser must not read the consumed stream again
    next();
  });
  req.on('error', () => {
    if (!done) refuse('INVALID_JSON');
  });
}

/**
 * Registered in `applyBodyParsers` before the global JSON parser. Open and read take no body (D8):
 * a body is answered 400 without being read. The money update (FEAT-CAS-02) and the recovery
 * installment (FEAT-CAS-03 A2, D20) read their own body; the installment list takes none.
 */
export function registerFindingCaseGuard(app: { use: (...args: any[]) => unknown }): void {
  app.use(function findingCaseGuard(req: GuardRequest, res: ServerResponse, next: () => void) {
    if (req.url) req.url = rewriteCasePath(req.url);
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    const method = req.method;
    if (method === 'PATCH' && MONEY_PATH.test(pathname)) return readMoneyBody(req, next);
    if (method === 'POST' && RECOVERIES_PATH.test(pathname)) return readMoneyBody(req, next);
    const listing = method === 'GET' && RECOVERIES_PATH.test(pathname);
    if (!listing && ((method !== 'GET' && method !== 'POST') || !CASE_PATH.test(pathname)))
      return next();
    if (hasBody(req.headers)) return refuseBody(req, res, 'NOT_ALLOWED');
    next();
  });
}
