import type { IncomingMessage } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { hasDuplicateTopLevelKey } from '../carrier-statements/statement-body-parser';

/**
 * The submit route as Express matches it: optional absolute-form origin, case-insensitive,
 * optional trailing slash. Groups: prefix, claim id, `/submit` plus the rest of the target.
 */
const SUBMIT_TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/claims\/)([^/?#]+)(\/submit\/?(?:[?#].*)?)$/is;
/** The pathname Express routes on. */
const SUBMIT_PATH = /^\/api\/v1\/claims\/[^/]+\/submit\/?$/i;
const INTAKE_PATH = /^\/api\/v1\/claims\/?$/i;
const CLAIM_INTAKE_BODY_LIMIT = 4096;
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** `{"confirm":true}` fits many times over. */
export const CLAIM_SUBMIT_BODY_LIMIT = 1024;
/** Decodes cleanly and is not a UUID, so the service answers its canonical 404. */
const UNKNOWN = 'invalid';

type BodyRequest = IncomingMessage & {
  body?: unknown;
  path?: string;
  _body?: boolean;
  claimSubmitBodyError?: SubmitBodyError;
};

function decodable(segment: string): boolean {
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * D7: Express decodes `:id` before Nest runs, and an undecodable segment (`%FF`) would become its
 * own 400 quoting the value. Such a segment becomes a fixed unknown id, so the guards answer
 * 401/403 first and the service then gives the canonical 404. The raw value is never kept.
 */
export function rewriteSubmitPath(url: string): string {
  const m = SUBMIT_TARGET.exec(url);
  if (!m || decodable(m[2])) return url;
  return `${m[1]}${UNKNOWN}${m[3]}`;
}

function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/**
 * D7: an empty body without a conflicting media type becomes `{}`, so unauthenticated calls still
 * meet 401/403 and the missing confirmation is a 400 after them. Otherwise strict JSON: UTF-8,
 * `application/json`, no duplicated key (JSON.parse would keep the last `confirm`).
 */
export function parseSubmitBody(contentType: string | undefined, raw: Buffer): unknown {
  if (!raw.length) {
    if (contentType !== undefined && !isJsonMediaType(contentType)) throw new Error('not JSON');
    return {};
  }
  if (!isJsonMediaType(contentType)) throw new Error('not JSON');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  const body: unknown = JSON.parse(text);
  if (hasDuplicateTopLevelKey(text)) throw new Error('duplicate key');
  return body;
}

/** Why the body was refused; kept on the request until the guards and the shop check have run. */
export type SubmitBodyError = 'INVALID_JSON' | 'TOO_LONG';

/**
 * D1: "a session without a shop is 403 before the id, key or body is read". The reader only
 * records a refused body; the controller raises it after 401/403 with the canonical envelope.
 * The submitted text is never echoed: the parser's own message can quote it.
 */
export function raiseSubmitBodyError(req: { claimSubmitBodyError?: SubmitBodyError }): void {
  const reason = req.claimSubmitBodyError;
  if (!reason) return;
  const tooLarge = reason === 'TOO_LONG';
  throw new CanonicalApiException(
    tooLarge ? 413 : 400,
    tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    'Nội dung yêu cầu không hợp lệ',
    false,
    undefined,
    [{ field: 'body', code: reason, message: 'Kiểm tra nội dung yêu cầu' }]
  );
}

function readBody(req: BodyRequest, next: () => void, limit: number): void {
  let done = false;
  const refuse = (reason: SubmitBodyError) => {
    done = true;
    req.claimSubmitBodyError = reason;
    req.body = undefined;
    req._body = true;
    // body-parser 2.4 ignores `_body`: while the stream is unfinished a later parser would still
    // read it (and answer 400/413/415 before the guards), so the request no longer declares a body.
    delete req.headers['content-length'];
    delete req.headers['transfer-encoding'];
    req.resume(); // an oversized body is drained, never buffered
    next();
  };
  // Content-Length is a decimal count ("00" is an empty body); Node rejects other forms itself.
  const declared = req.headers['content-length'];
  if (declared !== undefined && /^[0-9]+$/.test(declared) && Number(declared) > limit)
    return refuse('TOO_LONG');
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    if (done) return;
    size += chunk.length;
    if (size <= limit) return void chunks.push(chunk);
    chunks.length = 0;
    refuse('TOO_LONG');
  });
  req.on('end', () => {
    if (done) return;
    let body: unknown;
    try {
      body = parseSubmitBody(req.headers['content-type'], Buffer.concat(chunks));
    } catch {
      return refuse('INVALID_JSON');
    }
    done = true;
    req.body = body;
    next();
  });
  req.on('error', () => {
    if (!done) refuse('INVALID_JSON');
  });
}

/**
 * Registered in `applyBodyParsers` before the global JSON parser: the path guard first, then the
 * route-scoped reader for intake and submission, which consumes the request (or, for a
 * refused body, drains it and drops its body headers) so the global parser skips it. A malformed or oversized body is recorded, not answered, so the session,
 * permission and shop checks still answer 401/403 first.
 */
export function registerClaimSubmitHttp(app: { use: (...args: any[]) => unknown }): void {
  app.use(function claimSubmitPathGuard(req: BodyRequest, _res: unknown, next: () => void) {
    if (req.url) req.url = rewriteSubmitPath(req.url);
    next();
  });
  app.use(function claimSubmitJsonParser(req: BodyRequest, _res: unknown, next: () => void) {
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (req.method !== 'POST') return next();
    if (SUBMIT_PATH.test(pathname)) return readBody(req, next, CLAIM_SUBMIT_BODY_LIMIT);
    if (INTAKE_PATH.test(pathname)) return readBody(req, next, CLAIM_INTAKE_BODY_LIMIT);
    next();
  });
}
