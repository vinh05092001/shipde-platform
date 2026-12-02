import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';

/** The route as Express matches it: case-insensitive, optional trailing slash. */
const ROUTE_PATH = /^\/api\/v1\/privacy\/retention-policies\/?$/i;
/** The one parameter allowed: `charset=utf-8`, as a token or a fully quoted string. */
const UTF8_CHARSET = /^charset=(?:utf-8|"utf-8")$/i;
/** Two short fields fit many times over. */
export const RETENTION_BODY_LIMIT = 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

/** What was wrong with the body; the controller reports it only after the session checks. */
export type RetentionBodyProblem = 'too_large' | 'invalid_json';

/** Express's request; `retentionRaw` keeps the decoded text for the strict literal checks. */
export type RetentionBodyRequest = IncomingMessage & {
  body?: unknown;
  path?: string;
  retentionRaw?: string;
  retentionBodyProblem?: RetentionBodyProblem;
};

/** Exactly `application/json`, with at most one `charset=utf-8` parameter. */
function isJsonMediaType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  // Only HTTP optional whitespace (space, tab); String.trim() would also strip NBSP and others.
  const [type, ...params] = contentType
    .split(';')
    .map((part) => part.replace(/^[ \t]+|[ \t]+$/g, ''));
  if (type.toLowerCase() !== 'application/json' || params.length > 1) return false;
  return params.every((param) => UTF8_CHARSET.test(param));
}

/** Strict reading: an empty body, another media type or invalid UTF-8 is not JSON. */
export function parseRetentionBody(contentType: string | undefined, raw: Buffer) {
  if (!raw.length || !isJsonMediaType(contentType)) throw new Error('not JSON');
  const text = UTF8.decode(raw);
  return { text, body: JSON.parse(text) as unknown };
}

/**
 * The flagged body problem as a canonical error. The controller throws it after the guards and the
 * session/shop binding, so 401 and 403 always come first (AC-SEC-01-05). The text is never echoed.
 */
export function retentionBodyError(problem: RetentionBodyProblem): CanonicalApiException {
  const large = problem === 'too_large';
  return new CanonicalApiException(
    large ? 413 : 400,
    large ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    'Nội dung yêu cầu không hợp lệ',
    false,
    undefined,
    [{ field: 'body', code: large ? 'TOO_LONG' : 'INVALID_JSON', message: 'Kiểm tra nội dung' }]
  );
}

/**
 * Reads the whole body and records what it found (FEAT-SEC-01 D7). It never answers: a malformed
 * or oversized body only sets `retentionBodyProblem`. PUT needs strict JSON; any other method's
 * body is ignored unless it claims to be JSON and is malformed. The stream always ends before
 * `next`, so the global JSON parser (which skips a finished stream) never sees it.
 */
export function readRetentionBody(
  req: RetentionBodyRequest,
  _res: ServerResponse,
  next: () => void
): void {
  const strict = req.method === 'PUT';
  const length = Number(req.headers['content-length'] ?? 0);
  // A bodiless read continues at once: there is no stream end to wait for.
  if (!strict && req.headers['transfer-encoding'] === undefined && !(length > 0)) return next();
  // Decimal only: a leading zero ("00") is still a length, never an octal or hex number.
  const declared = req.headers['content-length'];
  const chunks: Buffer[] = [];
  let size = 0;
  let done = false;
  const finish = (problem?: RetentionBodyProblem) => {
    if (done) return;
    done = true;
    if (problem) req.retentionBodyProblem = problem;
    next();
  };
  if (declared && /^[0-9]+$/.test(declared) && Number(declared) > RETENTION_BODY_LIMIT) {
    req.retentionBodyProblem = 'too_large';
  }
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > RETENTION_BODY_LIMIT) req.retentionBodyProblem = 'too_large';
    if (!req.retentionBodyProblem) chunks.push(chunk);
    else chunks.length = 0;
  });
  req.on('end', () => {
    if (req.retentionBodyProblem) return finish(req.retentionBodyProblem);
    const raw = Buffer.concat(chunks);
    const contentType = req.headers['content-type'];
    let problem: RetentionBodyProblem | undefined;
    try {
      if (strict) {
        const { text, body } = parseRetentionBody(contentType, raw);
        req.body = body;
        req.retentionRaw = text;
      } else if (raw.length && /json/i.test(contentType ?? '')) {
        // A read ignores its body; one that claims JSON must still be JSON (canonical 400).
        JSON.parse(UTF8.decode(raw));
      }
    } catch {
      problem = 'invalid_json';
    }
    finish(problem);
  });
  req.on('error', () => finish('invalid_json'));
}

/** Route-scoped: register before the global JSON parser (see body-parsers.ts). */
export function registerRetentionBodyParser(app: { use: (...args: any[]) => unknown }): void {
  // A distinct name keeps Nest from treating its global `jsonParser` as already registered.
  app.use(function retentionJsonParser(
    req: RetentionBodyRequest,
    res: ServerResponse,
    next: () => void
  ) {
    // Match the pathname Express routes on, so an absolute-form target cannot skip this reader.
    const pathname = req.path ?? (req.url ?? '').split('?')[0];
    if (!ROUTE_PATH.test(pathname)) return next();
    readRetentionBody(req, res, next);
  });
}
