import type { IncomingMessage } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { isJsonMediaType, jsonProblem } from '../shipment-drafts/shipment-draft-body-parser';

export const PERIOD_PATH = '/api/v1/audit-periods';
/** A period body is one id and two dates; 4 KiB is many times that. */
export const PERIOD_BODY_LIMIT = 4 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal: true });

type Problem = 'too_large' | 'invalid_json' | 'not_json' | 'duplicate_key' | 'non_integer_number';
type PeriodRequest = IncomingMessage & {
  body?: unknown;
  /** Set when the body is unusable; the controller raises it after the guards (D7). */
  periodBodyProblem?: Problem;
};

const MESSAGES: Record<Problem, string> = {
  too_large: 'Nội dung yêu cầu quá lớn',
  invalid_json: 'Nội dung JSON không hợp lệ',
  not_json: 'Nội dung phải là JSON UTF-8 không nén',
  duplicate_key: 'Nội dung JSON có trường bị lặp',
  non_integer_number: 'Mọi số phải là số nguyên, không có phần thập phân hoặc số mũ',
};

/** Content-Length as a decimal byte count (`00` is empty); anything else is not a length. */
export function contentLength(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  return /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
}

/**
 * Strict JSON: valid UTF-8, parseable, without a repeated key in any object and without a number
 * literal whose fraction or exponent JSON.parse would round to an integer (`1e3`, `5.0`; the
 * settlement batch amounts, FEAT-BAT-02 D7).
 */
export function parsePeriodBody(raw: Buffer): { body: unknown } | Problem {
  let text: string;
  let body: unknown;
  try {
    text = UTF8.decode(raw);
    body = JSON.parse(text);
  } catch {
    return 'invalid_json';
  }
  return jsonProblem(text) ?? { body };
}

/**
 * FEAT-BAT-02 D7: an undecodable path segment (`%FF`) would become Express's own 400. Replace it
 * with a fixed non-UUID, so the guards run first and the handler answers the canonical 404. The
 * close and reopen commands (FEAT-BAT-03 D7) rely on the same rewrite.
 */
export function rewritePeriodPath(url: string): string {
  const cut = url.search(/[?#]/);
  const path = cut < 0 ? url : url.slice(0, cut);
  const safe = path
    .split('/')
    .map((segment) => {
      try {
        decodeURIComponent(segment);
        return segment;
      } catch {
        return 'invalid';
      }
    })
    .join('/');
  return cut < 0 ? safe : safe + url.slice(cut);
}

/**
 * The global JSON parser reads any request that declares a length or transfer coding, so the
 * headers go once this reader has taken the body (FEAT-RET-05 custody pattern).
 */
function dropBodyHeaders(req: PeriodRequest) {
  delete req.headers['content-length'];
  delete req.headers['transfer-encoding'];
}

/**
 * D7: session, shop and permission decide before any input is judged, so a body problem is never
 * answered here. It is recorded on the request, the body headers are dropped, the rest of the body
 * is drained unread and routing continues to the guards; the controller raises it afterwards.
 */
function defer(req: PeriodRequest, next: () => void, problem: Problem) {
  req.periodBodyProblem = problem;
  req.body = undefined;
  dropBodyHeaders(req);
  req.resume();
  next();
}

/** Reads the whole body up to the limit, then hands the bytes to `done`; never answers. */
function readBody(
  req: PeriodRequest,
  done: (raw: Buffer) => Problem | undefined,
  next: () => void
) {
  const chunks: Buffer[] = [];
  let size = 0;
  let finished = false;
  const fail = (problem: Problem) => {
    if (finished) return;
    finished = true;
    chunks.length = 0;
    defer(req, next, problem);
  };
  req.on('data', (chunk: Buffer) => {
    if (finished) return;
    size += chunk.length;
    if (size > PERIOD_BODY_LIMIT) return fail('too_large');
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (finished) return;
    const problem = done(Buffer.concat(chunks));
    if (problem) return fail(problem);
    finished = true;
    dropBodyHeaders(req);
    next();
  });
  req.on('error', () => fail('invalid_json'));
}

/** The body problem the reader recorded, as the canonical 400/413, or null (D7). */
export function recordedPeriodBodyProblem(req: unknown): CanonicalApiException | null {
  const problem = (req as PeriodRequest | null)?.periodBodyProblem;
  if (!problem || !Object.hasOwn(MESSAGES, problem)) return null;
  const message = MESSAGES[problem];
  const tooLarge = problem === 'too_large';
  // The submitted text is never echoed.
  return new CanonicalApiException(
    tooLarge ? 413 : 400,
    tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
    message,
    false,
    undefined,
    [{ field: 'body', code: problem.toUpperCase(), message }]
  );
}

/**
 * FEAT-BAT-02 D5: called by a settlement batch handler after its 403 check; raises the body problem
 * the reader recorded as the canonical 400/413, otherwise returns the parsed body.
 */
export function periodBody(req: unknown): unknown {
  const problem = recordedPeriodBodyProblem(req);
  if (problem) throw problem;
  return (req as PeriodRequest | null)?.body;
}

/**
 * Route-scoped body reader for /audit-periods (FEAT-BAT-01 D7). Registered in `applyBodyParsers`
 * before the global JSON parser, it consumes every body sent on the path, so that parser never sees
 * one. A malformed, duplicate-key, non-JSON, compressed or oversized body is only recorded: the
 * guards answer 401/403 first and the controller raises the canonical 400/413 after them (close and
 * reopen bodies too, FEAT-BAT-03). A body sent with a read is drained unparsed. Requests without a
 * body continue untouched; the create validator turns a missing body into a field error.
 */
export function registerPeriodBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(
    PERIOD_PATH,
    function periodBodyParser(req: PeriodRequest, _res: unknown, next: () => void) {
      if (req.url) req.url = rewritePeriodPath(req.url);
      const length = contentLength(req.headers['content-length']);
      const chunked = req.headers['transfer-encoding'] !== undefined;
      if (!chunked && length === 0) {
        // A declared empty body still reaches the global parser through its length header, which
        // would judge the media type (415) before the guards; without it the parser skips (review mq2).
        delete req.headers['content-length'];
        return next();
      }
      if (!chunked && length === null) return next();
      if (length !== null && !(length <= PERIOD_BODY_LIMIT))
        return defer(req, next, Number.isNaN(length) ? 'invalid_json' : 'too_large');
      if (req.method !== 'POST') return readBody(req, () => undefined, next);
      const encoding = String(req.headers['content-encoding'] ?? 'identity').toLowerCase();
      if (encoding !== 'identity' || !isJsonMediaType(req.headers['content-type']))
        return defer(req, next, 'not_json');
      readBody(
        req,
        (raw) => {
          const parsed = parsePeriodBody(raw);
          if (typeof parsed === 'string') return parsed;
          req.body = parsed.body;
          return undefined;
        },
        next
      );
    }
  );
}
